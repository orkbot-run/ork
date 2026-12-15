// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Duration;

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use futures_util::{SinkExt, StreamExt};
use rustls::pki_types::ServerName;
use rustls::ClientConfig;
use rustls_platform_verifier::BuilderVerifierExt;
use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;
use tokio::task::AbortHandle;
use tokio_rustls::TlsConnector;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue, Uri};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{client_async_with_config, MaybeTlsStream, WebSocketStream};
use tokio_util::sync::CancellationToken;
use url::Url;

use crate::{
    client_config, verify_peer, HttpHeader, HttpRequest, HttpResponseHead, InstallationHttp,
    InstallationWebSocket, TransportError, BUFFER_LIMIT, MAX_CHUNK,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Identity {
    protocol: String,
    server_id: String,
    binding_version: u64,
    key_fingerprint: String,
    certificate: String,
    #[serde(default)]
    origin: Option<String>,
}

#[derive(uniffi::Record)]
pub struct RelayRoute {
    pub origin: String,
    pub ticket: String,
    pub organization_id: String,
    pub workspace_id: String,
}

// Accounts and product bearers have different purposes and must never reach the outer relay.
fn relay_capability(route: &RelayRoute, connection: &InstallationConnection) -> bool {
    if route.ticket.len() > 16 * 1024 {
        return false;
    }
    let parts = route.ticket.split('.').collect::<Vec<_>>();
    let claims = (|| {
        if parts.len() != 3 || parts.iter().any(|part| part.is_empty()) {
            return None;
        }
        let bytes = URL_SAFE_NO_PAD.decode(parts[1]).ok()?;
        serde_json::from_slice::<serde_json::Value>(&bytes).ok()
    })();
    let Some(claims) = claims else { return false };
    claims["purpose"] == "ork-relay-channel-v1"
        && claims["aud"] == route.origin
        && claims["server_id"] == connection.server_id
        && claims["binding_version"] == connection.binding_version
        && claims["installation_key"] == connection.fingerprint
        && claims["organization_id"] == route.organization_id
        && claims["workspace_id"] == route.workspace_id
}

/// Bound the HTTP upgrade response before the WebSocket library starts enforcing frame limits.
struct BootstrapStream {
    stream: MaybeTlsStream<TcpStream>,
    remaining: Option<usize>,
}

impl AsyncRead for BootstrapStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        output: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.remaining == Some(0) {
            return Poll::Ready(Err(io::ErrorKind::InvalidData.into()));
        }
        let before = output.filled().len();
        let result = Pin::new(&mut self.stream).poll_read(cx, output);
        if let Some(remaining) = &mut self.remaining {
            let count = output.filled().len() - before;
            if count > *remaining {
                return Poll::Ready(Err(io::ErrorKind::InvalidData.into()));
            }
            *remaining -= count;
        }
        result
    }
}

impl AsyncWrite for BootstrapStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        input: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, input)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

type Socket = WebSocketStream<BootstrapStream>;

async fn socket(
    address: &Url,
    ticket: Option<&str>,
    reuse: bool,
) -> Result<Socket, TransportError> {
    let host = address.host_str().ok_or(TransportError::InvalidRequest)?;
    let host = host.trim_start_matches('[').trim_end_matches(']');
    let tcp = TcpStream::connect((
        host,
        address
            .port_or_known_default()
            .ok_or(TransportError::InvalidRequest)?,
    ))
    .await
    .map_err(|_| TransportError::NetworkRefused)?;
    tcp.set_nodelay(true)
        .map_err(|_| TransportError::NetworkRefused)?;
    let stream = if address.scheme() == "wss" {
        let mut config =
            ClientConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
                .with_protocol_versions(&[&rustls::version::TLS13])
                .map_err(|_| TransportError::TlsRefused)?
                .with_platform_verifier()
                .map_err(|_| TransportError::TlsRefused)?
                .with_no_client_auth();
        config.alpn_protocols = vec![b"http/1.1".to_vec()];
        config.enable_early_data = false;
        config.resumption = rustls::client::Resumption::disabled();
        let name =
            ServerName::try_from(host.to_owned()).map_err(|_| TransportError::InvalidRequest)?;
        MaybeTlsStream::Rustls(
            TlsConnector::from(Arc::new(config))
                .connect(name, tcp)
                .await
                .map_err(|_| TransportError::TlsRefused)?,
        )
    } else {
        MaybeTlsStream::Plain(tcp)
    };
    let mut request = address
        .as_str()
        .into_client_request()
        .map_err(|_| TransportError::InvalidRequest)?;
    request
        .headers_mut()
        .insert("origin", HeaderValue::from_static("orkbot://"));
    if ticket.is_none() && reuse {
        request.headers_mut().insert(
            "x-ork-installation-channel",
            HeaderValue::from_static("sequential-v1"),
        );
    }
    if let Some(ticket) = ticket {
        request.headers_mut().insert(
            "authorization",
            HeaderValue::from_str(&format!("Bearer {ticket}"))
                .map_err(|_| TransportError::InvalidRequest)?,
        );
    }
    let config = WebSocketConfig::default()
        .read_buffer_size(BUFFER_LIMIT)
        .write_buffer_size(0)
        .max_write_buffer_size(MAX_CHUNK)
        .max_frame_size(Some(MAX_CHUNK))
        .max_message_size(Some(MAX_CHUNK));
    let (mut socket, _) = client_async_with_config(
        request,
        BootstrapStream {
            stream,
            remaining: Some(64 * 1024),
        },
        Some(config),
    )
    .await
    .map_err(|_| TransportError::NetworkRefused)?;
    socket.get_mut().remaining = None;
    Ok(socket)
}

/// The same bounded socket and pinned HTTP implementation runs on every native platform.
#[derive(uniffi::Object)]
pub struct InstallationConnection {
    origin: String,
    address: Url,
    server_id: String,
    binding_version: u64,
    fingerprint: String,
    relay_ticket: Option<String>,
    started: AtomicBool,
    requests: AtomicUsize,
    allow_reuse: AtomicBool,
    canceled: CancellationToken,
    inner: Mutex<Option<Arc<InstallationHttp>>>,
    drivers: Mutex<Vec<AbortHandle>>,
}

impl Drop for InstallationConnection {
    fn drop(&mut self) {
        self.cancel();
    }
}

impl InstallationConnection {
    fn register(&self, handle: AbortHandle) {
        let mut drivers = self
            .drivers
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        if self.canceled.is_cancelled() {
            handle.abort();
        } else {
            drivers.push(handle);
        }
    }
    fn stop_drivers(&self) {
        for handle in self
            .drivers
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .iter()
        {
            handle.abort();
        }
    }
    fn operation(&self) -> Result<Arc<InstallationHttp>, TransportError> {
        if self.canceled.is_cancelled() {
            return Err(TransportError::Canceled);
        }
        self.inner
            .lock()
            .map_err(|_| TransportError::Closed)?
            .clone()
            .ok_or(TransportError::NotStarted)
    }
    async fn connect_outer(
        &self,
        allow_reuse: bool,
    ) -> Result<(Socket, Vec<u8>, String, bool), TransportError> {
        let mut socket = socket(&self.address, self.relay_ticket.as_deref(), allow_reuse).await?;
        let message = socket
            .next()
            .await
            .ok_or(TransportError::NetworkRefused)?
            .map_err(|_| TransportError::NetworkRefused)?;
        let Message::Text(text) = message else {
            return Err(TransportError::InvalidIdentity);
        };
        if text.len() > 32 * 1024 {
            return Err(TransportError::InvalidIdentity);
        }
        let identity: Identity =
            serde_json::from_str(&text).map_err(|_| TransportError::InvalidIdentity)?;
        let reusable = allow_reuse
            && self.relay_ticket.is_none()
            && identity.protocol == "ork-installation-tls-sequential-v1";
        if !(identity.protocol == "ork-installation-tls-v1" || reusable)
            || identity.server_id != self.server_id
            || identity.binding_version != self.binding_version
            || identity.key_fingerprint != self.fingerprint
            || identity.certificate.len() > 22 * 1024
        {
            return Err(TransportError::InvalidIdentity);
        }
        let certificate = STANDARD
            .decode(identity.certificate)
            .map_err(|_| TransportError::InvalidIdentity)?;
        let logical_origin = match (&self.relay_ticket, identity.origin) {
            (_, Some(origin)) => origin,
            (Some(_), None) => return Err(TransportError::InvalidIdentity),
            _ => self.origin.clone(),
        };
        if logical_origin.len() > 2048 {
            return Err(TransportError::InvalidIdentity);
        }
        Ok((socket, certificate, logical_origin, reusable))
    }

    async fn connect(&self) -> Result<Socket, TransportError> {
        let (socket, certificate, logical_origin, reusable) = self
            .connect_outer(self.allow_reuse.load(Ordering::SeqCst))
            .await?;
        let operation =
            InstallationHttp::new(certificate, self.fingerprint.clone(), logical_origin)?;
        if reusable {
            operation.enable_reuse();
        }
        if self.canceled.is_cancelled() {
            operation.cancel();
            return Err(TransportError::Canceled);
        }
        *self.inner.lock().map_err(|_| TransportError::Closed)? = Some(operation);
        Ok(socket)
    }
}

fn validate_ws_request(
    path: &str,
    headers: &[HttpHeader],
) -> Result<Vec<(HeaderName, HeaderValue)>, TransportError> {
    if path.len() > 16 * 1024
        || !path.starts_with('/')
        || path.starts_with("//")
        || path.bytes().any(|b| b <= b' ' || b == 0x7f)
        || headers.len() > 64
        || headers
            .iter()
            .map(|h| h.name.len() + h.value.len())
            .sum::<usize>()
            > 32 * 1024
    {
        return Err(TransportError::InvalidRequest);
    }
    let uri = path
        .parse::<Uri>()
        .map_err(|_| TransportError::InvalidRequest)?;
    if uri.scheme().is_some() || uri.authority().is_some() {
        return Err(TransportError::InvalidRequest);
    }
    let mut validated = Vec::with_capacity(headers.len());
    for header in headers {
        let name = HeaderName::from_bytes(header.name.as_bytes())
            .map_err(|_| TransportError::InvalidRequest)?;
        let lower = name.as_str();
        if matches!(
            lower,
            "host"
                | "origin"
                | "connection"
                | "upgrade"
                | "content-length"
                | "transfer-encoding"
                | "proxy-authorization"
                | "proxy-authenticate"
                | "proxy-connection"
                | "te"
                | "trailer"
                | "keep-alive"
                | "accept-encoding"
                | "forwarded"
                | "x-real-ip"
        ) || lower.starts_with("sec-websocket-")
            || lower.starts_with("x-forwarded-")
        {
            return Err(TransportError::InvalidRequest);
        }
        let value =
            HeaderValue::from_str(&header.value).map_err(|_| TransportError::InvalidRequest)?;
        validated.push((name, value));
    }
    Ok(validated)
}

impl InstallationConnection {
    /// Open a dedicated inner WebSocket inside the pinned TLS 1.3 installation tunnel.
    pub async fn open_websocket(
        self: &Arc<Self>,
        path: String,
        headers: Vec<HttpHeader>,
    ) -> Result<InstallationWebSocket, TransportError> {
        if self.canceled.is_cancelled() {
            return Err(TransportError::Canceled);
        }
        let validated_headers = validate_ws_request(&path, &headers)?;
        if self.started.swap(true, Ordering::SeqCst) {
            return Err(TransportError::AlreadyStarted);
        }
        self.requests.fetch_add(1, Ordering::SeqCst);
        let connected = tokio::select! {
            biased;
            _ = self.canceled.cancelled() => Err(TransportError::Canceled),
            result = tokio::time::timeout(Duration::from_secs(8), self.connect_outer(false)) =>
                result.map_err(|_| TransportError::NetworkRefused).and_then(|result| result),
        };
        let (socket, certificate, logical_origin, _) = match connected {
            Ok(parts) => parts,
            Err(error) => {
                self.cancel();
                return Err(error);
            }
        };
        let url = match Url::parse(&logical_origin) {
            Ok(url)
                if url.origin().ascii_serialization() == logical_origin
                    && url.username().is_empty()
                    && url.password().is_none()
                    && url.query().is_none()
                    && url.fragment().is_none() =>
            {
                url
            }
            _ => {
                self.cancel();
                return Err(TransportError::InvalidIdentity);
            }
        };
        let authority: String = url[url::Position::BeforeHost..url::Position::AfterPort].into();
        let (tls_config, server_name) = match client_config(certificate, &self.fingerprint) {
            Ok(cfg) => cfg,
            Err(error) => {
                self.cancel();
                return Err(error);
            }
        };
        let (inside, outside) = tokio::io::duplex(BUFFER_LIMIT);
        let (mut pump_read, mut pump_write) = tokio::io::split(outside);
        let (writer, mut reader) = socket.split();
        let writer = Arc::new(tokio::sync::Mutex::new(writer));
        let outgoing_writer = writer.clone();
        let out_handle = tokio::spawn(async move {
            let mut buffer = vec![0u8; BUFFER_LIMIT];
            while let Ok(count) = pump_read.read(&mut buffer).await {
                if count == 0
                    || outgoing_writer
                        .lock()
                        .await
                        .send(Message::Binary(buffer[..count].to_vec().into()))
                        .await
                        .is_err()
                {
                    break;
                }
            }
            let _ = outgoing_writer.lock().await.close().await;
        })
        .abort_handle();
        let in_handle = tokio::spawn(async move {
            while let Some(Ok(message)) = reader.next().await {
                match message {
                    Message::Binary(bytes) => {
                        if bytes.len() > MAX_CHUNK || pump_write.write_all(&bytes).await.is_err() {
                            break;
                        }
                    }
                    Message::Ping(bytes) => {
                        if writer
                            .lock()
                            .await
                            .send(Message::Pong(bytes))
                            .await
                            .is_err()
                        {
                            break;
                        }
                    }
                    Message::Pong(_) => {}
                    _ => break,
                }
            }
            let _ = pump_write.shutdown().await;
        })
        .abort_handle();
        self.register(out_handle.clone());
        self.register(in_handle.clone());

        let connector = TlsConnector::from(tls_config);
        let tls_result = tokio::select! {
            biased;
            _ = self.canceled.cancelled() => Err(TransportError::Canceled),
            result = tokio::time::timeout(
                Duration::from_secs(8),
                connector.connect_with(server_name, inside, |conn| {
                    conn.set_buffer_limit(Some(BUFFER_LIMIT));
                }),
            ) => match result {
                Ok(Ok(stream)) => Ok(stream),
                _ => Err(TransportError::TlsRefused),
            },
        };
        let tls_stream = match tls_result {
            Ok(stream) => match verify_peer(stream.get_ref().1, &self.fingerprint) {
                Ok(()) => stream,
                Err(error) => {
                    self.cancel();
                    return Err(error);
                }
            },
            Err(error) => {
                self.cancel();
                return Err(error);
            }
        };

        let ws_uri = format!("ws://{authority}{path}");
        let mut request = match ws_uri.into_client_request() {
            Ok(req) => req,
            Err(_) => {
                self.cancel();
                return Err(TransportError::InvalidRequest);
            }
        };
        request
            .headers_mut()
            .insert("origin", HeaderValue::from_static("orkbot://"));
        for (name, value) in validated_headers {
            request.headers_mut().append(name, value);
        }
        let ws_config = WebSocketConfig::default()
            .read_buffer_size(BUFFER_LIMIT)
            .write_buffer_size(0)
            .max_write_buffer_size(MAX_CHUNK)
            .max_frame_size(Some(4 * 1024 * 1024))
            .max_message_size(Some(8 * 1024 * 1024));
        let upgraded = tokio::select! {
            biased;
            _ = self.canceled.cancelled() => Err(TransportError::Canceled),
            result = tokio::time::timeout(
                Duration::from_secs(8),
                client_async_with_config(request, tls_stream, Some(ws_config)),
            ) => match result {
                Ok(Ok((ws_stream, _))) => Ok(ws_stream),
                _ => Err(TransportError::HttpRefused),
            },
        };
        match upgraded {
            Ok(ws_stream) => Ok(InstallationWebSocket::new(
                Arc::clone(self),
                ws_stream,
                self.canceled.child_token(),
                vec![out_handle, in_handle],
            )),
            Err(error) => {
                self.cancel();
                Err(error)
            }
        }
    }
}

#[cfg(test)]
#[path = "network_tests.rs"]
mod tests;

#[uniffi::export(async_runtime = "tokio")]
impl InstallationConnection {
    #[uniffi::constructor]
    pub fn new(
        origin: String,
        server_id: String,
        binding_version: u64,
        key_fingerprint: String,
    ) -> Result<Arc<Self>, TransportError> {
        let mut address = Url::parse(&origin).map_err(|_| TransportError::InvalidRequest)?;
        if address.origin().ascii_serialization() != origin
            || !address.username().is_empty()
            || address.password().is_some()
            || address.query().is_some()
            || address.fragment().is_some()
            || !(address.scheme() == "https"
                || (address.scheme() == "http" && crate::local_http_host(&address)))
            || uuid::Uuid::parse_str(&server_id)
                .map(|id| id.to_string() != server_id)
                .unwrap_or(true)
            || binding_version == 0
            || binding_version > 9_007_199_254_740_991
        {
            return Err(TransportError::InvalidRequest);
        }
        crate::installation_name(&key_fingerprint)?;
        let scheme = if address.scheme() == "https" {
            "wss"
        } else {
            "ws"
        };
        address
            .set_scheme(scheme)
            .map_err(|_| TransportError::InvalidRequest)?;
        address.set_path("/api/installation-transport/v1");
        Ok(Arc::new(Self {
            origin,
            address,
            server_id,
            binding_version,
            fingerprint: key_fingerprint,
            relay_ticket: None,
            started: AtomicBool::new(false),
            requests: AtomicUsize::new(0),
            allow_reuse: AtomicBool::new(false),
            canceled: CancellationToken::new(),
            inner: Mutex::new(None),
            drivers: Mutex::new(Vec::new()),
        }))
    }

    /// Only a short relay capability belongs on the outer connection. Product HTTP stays inside TLS.
    #[uniffi::constructor]
    pub fn via_relay(
        origin: String,
        server_id: String,
        binding_version: u64,
        key_fingerprint: String,
        route: RelayRoute,
    ) -> Result<Arc<Self>, TransportError> {
        if origin != format!("https://{server_id}.installation.ork.invalid") {
            return Err(TransportError::InvalidRequest);
        }
        let mut connection = Self::new(origin, server_id, binding_version, key_fingerprint)?;
        let mut address = Url::parse(&route.origin).map_err(|_| TransportError::InvalidRequest)?;
        if address.scheme() != "https"
            || address.origin().ascii_serialization() != route.origin
            || !address.username().is_empty()
            || address.password().is_some()
            || address.query().is_some()
            || address.fragment().is_some()
            || !relay_capability(&route, &connection)
            || !route
                .ticket
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
        {
            return Err(TransportError::InvalidRequest);
        }
        let selected = Arc::get_mut(&mut connection).ok_or(TransportError::InvalidRequest)?;
        if route.origin == selected.origin {
            return Err(TransportError::InvalidRequest);
        }
        address
            .set_scheme("wss")
            .map_err(|_| TransportError::InvalidRequest)?;
        address.set_path("/api/relay/v1/channels");
        selected.address = address;
        selected.relay_ticket = Some(route.ticket);
        Ok(connection)
    }

    pub async fn start_request(&self, request: HttpRequest) -> Result<(), TransportError> {
        if self.canceled.is_cancelled() {
            return Err(TransportError::Canceled);
        }
        request.validate()?;
        if self.started.swap(true, Ordering::SeqCst) {
            return Err(TransportError::AlreadyStarted);
        }
        self.requests.fetch_add(1, Ordering::SeqCst);
        if let Ok(operation) = self.operation() {
            if let Err(error) = operation.start_request(request).await {
                self.cancel();
                return Err(error);
            }
            return Ok(());
        }
        let connected = tokio::select! {
            biased;
            _ = self.canceled.cancelled() => Err(TransportError::Canceled),
            result = tokio::time::timeout(Duration::from_secs(8), self.connect()) =>
                result.map_err(|_| TransportError::NetworkRefused).and_then(|result| result),
        };
        let socket = match connected {
            Ok(socket) => socket,
            Err(error) => {
                self.cancel();
                return Err(error);
            }
        };
        let operation = match self.operation() {
            Ok(operation) => operation,
            Err(error) => {
                self.cancel();
                return Err(error);
            }
        };
        let (writer, mut reader) = socket.split();
        let writer = Arc::new(tokio::sync::Mutex::new(writer));
        let outgoing = writer.clone();
        let output = operation.clone();
        self.register(
            tokio::spawn(async move {
                while let Ok(Some(bytes)) = output.take_encrypted().await {
                    if outgoing
                        .lock()
                        .await
                        .send(Message::Binary(bytes.into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
                let _ = outgoing.lock().await.close().await;
                let _ = output.finish_incoming().await;
            })
            .abort_handle(),
        );
        let input = operation.clone();
        self.register(
            tokio::spawn(async move {
                while let Some(Ok(message)) = reader.next().await {
                    match message {
                        Message::Binary(bytes) => {
                            if input.put_encrypted(bytes.to_vec()).await.is_err() {
                                break;
                            }
                        }
                        Message::Ping(bytes) => {
                            if writer
                                .lock()
                                .await
                                .send(Message::Pong(bytes))
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                        Message::Pong(_) => {}
                        _ => break,
                    }
                }
                let _ = input.finish_incoming().await;
            })
            .abort_handle(),
        );
        if let Err(error) = operation.start_request(request).await {
            self.cancel();
            return Err(error);
        }
        if self.canceled.is_cancelled() {
            return Err(TransportError::Canceled);
        }
        Ok(())
    }

    pub async fn write_body(&self, bytes: Vec<u8>) -> Result<bool, TransportError> {
        match self.operation()?.write_body(bytes).await {
            Ok(()) => Ok(true),
            Err(TransportError::Closed) => Ok(false),
            Err(error) => Err(error),
        }
    }
    pub async fn finish_body(&self) -> Result<(), TransportError> {
        self.operation()?.finish_body().await
    }
    pub async fn response_head(&self) -> Result<HttpResponseHead, TransportError> {
        self.operation()?.response_head().await
    }
    pub async fn read_body(&self) -> Result<Option<Vec<u8>>, TransportError> {
        let result = self.operation()?.read_body().await;
        if !matches!(result, Ok(Some(_))) && !self.operation()?.reusable_ready() {
            self.stop_drivers();
        }
        result
    }
    /// Opt in before starting; dedicated streams and relay connections stay on v1.
    pub fn enable_sequential_reuse(&self) {
        if !self.started.load(Ordering::SeqCst) && self.relay_ticket.is_none() {
            self.allow_reuse.store(true, Ordering::SeqCst);
        }
    }

    /// Only a fully consumed, negotiated channel may return to its owning document's pool.
    pub fn release_for_reuse(&self) -> bool {
        if self.requests.load(Ordering::SeqCst) < 16
            && self
                .operation()
                .map(|op| op.reusable_ready())
                .unwrap_or(false)
        {
            self.started
                .compare_exchange(true, false, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
        } else {
            false
        }
    }

    pub fn cancel(&self) {
        self.canceled.cancel();
        if let Ok(operation) = self.inner.lock() {
            if let Some(operation) = operation.as_ref() {
                operation.cancel();
            }
        }
        self.stop_drivers();
    }
}
