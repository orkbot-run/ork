// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

use super::*;
use crate::HttpHeader;
use serde_json::json;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tokio_tungstenite::accept_async;

const SERVER: &str = "10000000-0000-4000-8000-000000000001";
const ORGANIZATION: &str = "10000000-0000-4000-8000-000000000002";
const WORKSPACE: &str = "10000000-0000-4000-8000-000000000003";

struct RelayHeaders(Option<String>);
impl tokio_tungstenite::tungstenite::handshake::server::Callback for RelayHeaders {
    fn on_request(
        self,
        request: &tokio_tungstenite::tungstenite::handshake::server::Request,
        response: tokio_tungstenite::tungstenite::handshake::server::Response,
    ) -> Result<
        tokio_tungstenite::tungstenite::handshake::server::Response,
        tokio_tungstenite::tungstenite::handshake::server::ErrorResponse,
    > {
        if let Some(ticket) = self.0 {
            assert_eq!(request.uri().path(), "/api/relay/v1/channels");
            assert!(!request.headers().contains_key("x-ork-installation-channel"));
            assert_eq!(
                request.headers()["authorization"],
                format!("Bearer {ticket}")
            );
        } else {
            assert_eq!(request.uri().path(), "/api/installation-transport/v1");
            assert!(!request.headers().contains_key("authorization"));
            assert_eq!(
                request.headers()["x-ork-installation-channel"],
                "sequential-v1"
            );
        }
        assert!(!format!("{:?}", request.headers()).contains("private-test-token"));
        Ok(response)
    }
}

fn relay_route(fingerprint: &str, origin: &str) -> RelayRoute {
    let claims = json!({ "purpose": "ork-relay-channel-v1", "aud": origin,
        "server_id": SERVER, "organization_id": ORGANIZATION, "workspace_id": WORKSPACE,
        "binding_version": 1, "installation_key": fingerprint });
    RelayRoute {
        origin: origin.into(),
        ticket: format!(
            "e30.{}.signature",
            URL_SAFE_NO_PAD.encode(claims.to_string())
        ),
        organization_id: ORGANIZATION.into(),
        workspace_id: WORKSPACE.into(),
    }
}

#[test]
fn relay_refuses_account_tokens_wrong_scopes_and_noncanonical_routes_before_network() {
    let (_, _, fingerprint) = crate::tests::identity(false);
    let virtual_origin = format!("https://{SERVER}.installation.ork.invalid");
    let origin = "https://relay.example.test";
    let valid = relay_route(&fingerprint, origin);
    assert!(InstallationConnection::via_relay(
        virtual_origin.clone(),
        SERVER.into(),
        1,
        fingerprint.clone(),
        valid
    )
    .is_ok());
    for (name, value) in [
        ("purpose", json!("accounts-access-token")),
        ("aud", json!("https://accounts.example.test")),
        ("server_id", json!(WORKSPACE)),
        ("workspace_id", json!(SERVER)),
        ("organization_id", json!(SERVER)),
        ("binding_version", json!(2)),
        ("installation_key", json!("0".repeat(64))),
    ] {
        let mut route = relay_route(&fingerprint, origin);
        let payload = route.ticket.split('.').nth(1).unwrap();
        let mut claims: serde_json::Value =
            serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).unwrap()).unwrap();
        claims[name] = value;
        route.ticket = format!(
            "e30.{}.signature",
            URL_SAFE_NO_PAD.encode(claims.to_string())
        );
        assert!(
            InstallationConnection::via_relay(
                virtual_origin.clone(),
                SERVER.into(),
                1,
                fingerprint.clone(),
                route
            )
            .is_err(),
            "accepted {name}"
        );
    }
    for invalid in [
        "http://relay.example.test",
        "https://relay.example.test/",
        "https://relay.example.test?ticket=secret",
    ] {
        assert!(InstallationConnection::via_relay(
            virtual_origin.clone(),
            SERVER.into(),
            1,
            fingerprint.clone(),
            relay_route(&fingerprint, invalid)
        )
        .is_err());
    }
}

#[tokio::test]
async fn invalid_http_metadata_is_refused_before_opening_the_outer_channel() {
    let connection = InstallationConnection::new(
        "https://unreachable.invalid".into(),
        SERVER.into(),
        1,
        "a".repeat(64),
    )
    .unwrap();
    let result = connection
        .start_request(HttpRequest {
            method: "GET".into(),
            path: "/rpc/me".into(),
            has_body: false,
            headers: vec![HttpHeader {
                name: "origin".into(),
                value: "orkbot://".into(),
            }],
        })
        .await;
    assert!(matches!(result, Err(TransportError::InvalidRequest)));
}

#[tokio::test]
async fn relay_capability_stays_outside_pinned_http_and_logical_origin_stays_inside() {
    for (use_relay, offer_reuse) in [(false, false), (true, false), (false, true)] {
        let (cert, key, fingerprint) = crate::tests::identity(false);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("https://{}", listener.local_addr().unwrap());
        let route = relay_route(&fingerprint, &origin);
        let ticket = use_relay.then(|| route.ticket.clone());
        let mut client = if use_relay {
            InstallationConnection::via_relay(
                format!("https://{SERVER}.installation.ork.invalid"),
                SERVER.into(),
                1,
                fingerprint.clone(),
                route,
            )
            .unwrap()
        } else {
            InstallationConnection::new(
                origin.replacen("https:", "http:", 1),
                SERVER.into(),
                1,
                fingerprint.clone(),
            )
            .unwrap()
        };
        // This fixture covers inner TLS and headers. The separate outer TLS test uses platform trust.
        Arc::get_mut(&mut client)
            .unwrap()
            .address
            .set_scheme("ws")
            .unwrap();
        if !use_relay {
            client.enable_sequential_reuse();
        }
        let server = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let mut socket = tokio_tungstenite::accept_hdr_async(stream, RelayHeaders(ticket))
                .await
                .unwrap();
            socket.send(Message::Text(json!({ "protocol": if offer_reuse { "ork-installation-tls-sequential-v1" } else { "ork-installation-tls-v1" }, "serverId": SERVER,
            "bindingVersion": 1, "keyFingerprint": fingerprint, "certificate": STANDARD.encode(&cert),
            "origin": "http://127.0.0.1:5173" }).to_string().into())).await.unwrap();
            let (mut writer, mut reader) = socket.split();
            let (pump, inside) = tokio::io::duplex(BUFFER_LIMIT);
            let (mut incoming, mut outgoing) = tokio::io::split(pump);
            let input = tokio::spawn(async move {
                while let Some(Ok(Message::Binary(bytes))) = reader.next().await {
                    assert!(!bytes.windows(18).any(|part| part == b"private-test-token"));
                    if outgoing.write_all(&bytes).await.is_err() {
                        break;
                    }
                }
                let _ = outgoing.shutdown().await;
            });
            let output = tokio::spawn(async move {
                let mut bytes = [0; 8192];
                while let Ok(length) = incoming.read(&mut bytes).await {
                    if length == 0
                        || writer
                            .send(Message::Binary(bytes[..length].to_vec().into()))
                            .await
                            .is_err()
                    {
                        break;
                    }
                }
            });
            let stream = tokio_rustls::TlsAcceptor::from(crate::tests::server_config(cert, key))
                .accept(inside)
                .await
                .unwrap();
            let _ = hyper::server::conn::http1::Builder::new()
                .serve_connection(
                    hyper_util::rt::TokioIo::new(stream),
                    hyper::service::service_fn(
                        |request: hyper::Request<hyper::body::Incoming>| async move {
                            assert_eq!(request.headers()["host"], "127.0.0.1:5173");
                            assert_eq!(
                                request.headers()["authorization"],
                                "Bearer private-test-token"
                            );
                            assert_eq!(request.uri().path(), "/private");
                            let body = http_body_util::BodyExt::collect(request.into_body())
                                .await
                                .unwrap()
                                .to_bytes();
                            assert!(body.is_empty() || body == "{}");
                            Ok::<_, std::convert::Infallible>(hyper::Response::new(
                                http_body_util::Full::new(bytes::Bytes::from_static(
                                    b"private-response",
                                )),
                            ))
                        },
                    ),
                )
                .await;
            input.abort();
            output.abort();
        });
        let mut first = request();
        if offer_reuse {
            first.method = "POST".into();
            first.has_body = true;
        }
        client.start_request(first).await.unwrap();
        if offer_reuse {
            client.write_body(b"{}".to_vec()).await.unwrap();
            client.finish_body().await.unwrap();
        }
        assert_eq!(client.response_head().await.unwrap().status, 200);
        assert_eq!(
            client.read_body().await.unwrap().unwrap(),
            b"private-response"
        );
        assert!(client.read_body().await.unwrap().is_none());
        if offer_reuse {
            for _ in 1..16 {
                assert!(client.release_for_reuse());
                let mut next = request();
                next.method = "POST".into();
                next.has_body = true;
                client.start_request(next).await.unwrap();
                client.write_body(b"{}".to_vec()).await.unwrap();
                client.finish_body().await.unwrap();
                assert!(!client.release_for_reuse());
                assert_eq!(client.response_head().await.unwrap().status, 200);
                assert_eq!(
                    client.read_body().await.unwrap().unwrap(),
                    b"private-response"
                );
                assert!(client.read_body().await.unwrap().is_none());
            }
        }
        assert!(!client.release_for_reuse());
        client.cancel();
        tokio::time::timeout(Duration::from_secs(2), server)
            .await
            .unwrap_or_else(|_| {
                panic!("shutdown timed out: relay={use_relay}, reuse={offer_reuse}")
            })
            .unwrap();
    }
}

fn request() -> HttpRequest {
    HttpRequest {
        method: "GET".into(),
        path: "/private".into(),
        has_body: false,
        headers: vec![crate::HttpHeader {
            name: "authorization".into(),
            value: "Bearer private-test-token".into(),
        }],
    }
}

async fn upgrade_headers(stream: &mut tokio::net::TcpStream) -> Vec<u8> {
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        let mut byte = [0];
        stream.read_exact(&mut byte).await.unwrap();
        bytes.push(byte[0]);
        assert!(bytes.len() <= 8192);
    }
    bytes
}

async fn peer(
    message: Message,
    fingerprint: String,
) -> (Arc<InstallationConnection>, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut socket = accept_async(stream).await.unwrap();
        if socket.send(message).await.is_ok() {
            let next = tokio::time::timeout(Duration::from_secs(1), socket.next()).await;
            assert!(
                !matches!(next, Ok(Some(Ok(Message::Binary(_))))),
                "HTTP must not start before checking the selected identity"
            );
        }
    });
    (
        InstallationConnection::new(origin, SERVER.into(), 1, fingerprint).unwrap(),
        server,
    )
}

#[tokio::test]
async fn refuses_wrong_server_binding_fingerprint_certificate_and_protocol_before_tls() {
    let (cert, _, fingerprint) = crate::tests::identity(false);
    let (other, _, _) = crate::tests::identity(false);
    let envelope = json!({ "protocol": "ork-installation-tls-v1", "serverId": SERVER,
        "bindingVersion": 1, "keyFingerprint": fingerprint, "certificate": STANDARD.encode(cert) });
    let changes = [
        ("serverId", json!("20000000-0000-4000-8000-000000000001")),
        ("bindingVersion", json!(2)),
        ("keyFingerprint", json!("0".repeat(64))),
        ("certificate", json!(STANDARD.encode(other))),
        ("certificate", json!("invalid!")),
        ("protocol", json!("other-protocol")),
        ("unexpected", json!(true)),
    ];
    for (name, value) in changes {
        let mut changed = envelope.clone();
        changed[name] = value;
        let (client, server) = peer(
            Message::Text(changed.to_string().into()),
            fingerprint.clone(),
        )
        .await;
        assert!(matches!(
            client.start_request(request()).await,
            Err(TransportError::InvalidIdentity)
        ));
        server.await.unwrap();
    }
}

#[tokio::test]
async fn refuses_binary_or_oversized_identity_messages() {
    let (_, _, fingerprint) = crate::tests::identity(false);
    for message in [
        Message::Binary(vec![0; 128].into()),
        Message::Text("a".repeat(33 * 1024).into()),
        Message::Text("a".repeat(MAX_CHUNK + 1).into()),
    ] {
        let (client, server) = peer(message, fingerprint.clone()).await;
        assert!(client.start_request(request()).await.is_err());
        server.await.unwrap();
    }
}

#[tokio::test]
async fn cancellation_closes_a_pending_upgrade_without_exposing_the_product_bearer() {
    let (_, _, fingerprint) = crate::tests::identity(false);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = InstallationConnection::new(
        format!("http://{}", listener.local_addr().unwrap()),
        SERVER.into(),
        1,
        fingerprint,
    )
    .unwrap();
    let (ready, accepted) = oneshot::channel();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let bytes = upgrade_headers(&mut stream).await;
        assert!(!String::from_utf8_lossy(&bytes).contains("private-test-token"));
        ready.send(()).unwrap();
        assert_eq!(stream.read(&mut [0; 1]).await.unwrap(), 0);
    });
    let pending = client.clone();
    let opening = tokio::spawn(async move { pending.start_request(request()).await });
    accepted.await.unwrap();
    client.cancel();
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(1), opening)
            .await
            .unwrap()
            .unwrap(),
        Err(TransportError::Canceled)
    ));
    server.await.unwrap();
}

#[tokio::test]
async fn bounds_an_unfinished_http_upgrade_response() {
    let (_, _, fingerprint) = crate::tests::identity(false);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = InstallationConnection::new(
        format!("http://{}", listener.local_addr().unwrap()),
        SERVER.into(),
        1,
        fingerprint,
    )
    .unwrap();
    let server = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        upgrade_headers(&mut stream).await;
        let _ = stream
            .write_all(b"HTTP/1.1 101 Switching Protocols\r\nX-Large: ")
            .await;
        for _ in 0..32 {
            if stream.write_all(&[b'a'; 4096]).await.is_err() {
                return;
            }
        }
        let _ = stream.read(&mut [0; 1]).await;
    });
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(2), client.start_request(request()))
            .await
            .unwrap(),
        Err(TransportError::NetworkRefused)
    ));
    server.await.unwrap();
}

#[tokio::test]
async fn does_not_follow_an_upgrade_redirect() {
    let (_, _, fingerprint) = crate::tests::identity(false);
    let destination = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = destination.local_addr().unwrap();
    let called = Arc::new(AtomicBool::new(false));
    let seen = called.clone();
    let other = tokio::spawn(async move {
        let (mut stream, _) = destination.accept().await.unwrap();
        seen.store(true, Ordering::SeqCst);
        let mut buffer = [0; 8192];
        let _ = stream.read(&mut buffer).await;
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
            .await;
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = InstallationConnection::new(
        format!("http://{}", listener.local_addr().unwrap()),
        SERVER.into(),
        1,
        fingerprint,
    )
    .unwrap();
    let first = tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        upgrade_headers(&mut stream).await;
        stream.write_all(format!("HTTP/1.1 302 Found\r\nLocation: ws://{address}/other\r\nContent-Length: 0\r\n\r\n").as_bytes()).await.unwrap();
    });
    assert!(matches!(
        client.start_request(request()).await,
        Err(TransportError::NetworkRefused)
    ));
    assert!(!called.load(Ordering::SeqCst));
    first.await.unwrap();
    other.abort();
}

#[tokio::test]
async fn outer_tls_rejects_an_untrusted_certificate() {
    let key = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let cert = rcgen::CertificateParams::new(vec!["127.0.0.1".into()])
        .unwrap()
        .self_signed(&key)
        .unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (_, _, fingerprint) = crate::tests::identity(false);
    let client = InstallationConnection::new(
        format!("https://{}", listener.local_addr().unwrap()),
        SERVER.into(),
        1,
        fingerprint,
    )
    .unwrap();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(crate::tests::server_config(
            cert.der().to_vec(),
            key.serialize_der(),
        ));
        assert!(acceptor.accept(stream).await.is_err());
    });
    assert!(matches!(
        client.start_request(request()).await,
        Err(TransportError::TlsRefused)
    ));
    server.await.unwrap();
}

#[test]
fn direct_local_http_routes_still_require_the_pinned_inner_channel() {
    let (_, _, fingerprint) = crate::tests::identity(false);
    for origin in [
        "http://localhost",
        "http://host.local:5173",
        "http://127.0.0.2",
        "http://10.1.2.3",
        "http://172.16.1.2",
        "http://192.168.1.2",
        "http://100.64.0.1",
        "http://[fc00::1]",
        "http://[::1]",
    ] {
        assert!(
            InstallationConnection::new(origin.into(), SERVER.into(), 1, fingerprint.clone())
                .is_ok(),
            "{origin}"
        );
    }
    for origin in [
        "http://public.example.test",
        "http://8.8.8.8",
        "http://169.254.169.254",
        "http://100.100.100.200",
        "http://[fd00:ec2::254]",
        "http://[::ffff:10.1.2.3]",
        "http://10.1.2.3/path",
        "http://user@10.1.2.3",
    ] {
        assert!(
            InstallationConnection::new(origin.into(), SERVER.into(), 1, fingerprint.clone())
                .is_err(),
            "{origin}"
        );
    }
}

#[tokio::test]
async fn inner_websocket_rejects_forbidden_headers_and_paths_before_network() {
    let connection = InstallationConnection::new(
        "https://unreachable.invalid".into(),
        SERVER.into(),
        1,
        "a".repeat(64),
    )
    .unwrap();
    for bad_path in ["//evil.example/stream", "relative/path", "/bad path"] {
        let result = connection.open_websocket(bad_path.into(), vec![]).await;
        assert!(
            matches!(result, Err(TransportError::InvalidRequest)),
            "path={bad_path}"
        );
    }
    for bad_header in [
        "host",
        "origin",
        "sec-websocket-key",
        "x-forwarded-for",
        "connection",
        "upgrade",
    ] {
        let result = connection
            .open_websocket(
                "/api/computer/stream".into(),
                vec![HttpHeader {
                    name: bad_header.into(),
                    value: "value".into(),
                }],
            )
            .await;
        assert!(
            matches!(result, Err(TransportError::InvalidRequest)),
            "header={bad_header}"
        );
    }
}

#[tokio::test]
async fn inner_websocket_tunnels_text_and_large_binary_frames_over_pinned_tls() {
    let (cert, key, fingerprint) = crate::tests::identity(false);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let mut client =
        InstallationConnection::new(origin, SERVER.into(), 1, fingerprint.clone()).unwrap();
    Arc::get_mut(&mut client)
        .unwrap()
        .address
        .set_scheme("ws")
        .unwrap();
    let server = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut outer = tokio_tungstenite::accept_async(stream).await.unwrap();
        outer
            .send(Message::Text(
                json!({
                    "protocol": "ork-installation-tls-v1",
                    "serverId": SERVER,
                    "bindingVersion": 1,
                    "keyFingerprint": fingerprint,
                    "certificate": STANDARD.encode(&cert),
                    "origin": "http://127.0.0.1:5173"
                })
                .to_string()
                .into(),
            ))
            .await
            .unwrap();
        let (mut outer_writer, mut outer_reader) = outer.split();
        let (pump, inside) = tokio::io::duplex(BUFFER_LIMIT);
        let (mut incoming, mut outgoing) = tokio::io::split(pump);
        let input = tokio::spawn(async move {
            while let Some(Ok(Message::Binary(bytes))) = outer_reader.next().await {
                if outgoing.write_all(&bytes).await.is_err() {
                    break;
                }
            }
            let _ = outgoing.shutdown().await;
        });
        let output = tokio::spawn(async move {
            let mut bytes = [0; 8192];
            while let Ok(length) = incoming.read(&mut bytes).await {
                if length == 0
                    || outer_writer
                        .send(Message::Binary(bytes[..length].to_vec().into()))
                        .await
                        .is_err()
                {
                    break;
                }
            }
        });
        let tls_stream = tokio_rustls::TlsAcceptor::from(crate::tests::server_config(cert, key))
            .accept(inside)
            .await
            .unwrap();
        let mut inner_ws = tokio_tungstenite::accept_hdr_async(
            tls_stream,
            #[allow(clippy::result_large_err)]
            |req: &tokio_tungstenite::tungstenite::handshake::server::Request,
             resp: tokio_tungstenite::tungstenite::handshake::server::Response| {
                assert_eq!(req.headers()["host"], "127.0.0.1:5173");
                assert_eq!(req.headers()["origin"], "orkbot://");
                assert_eq!(req.headers()["authorization"], "Bearer inner-token");
                assert_eq!(
                    req.uri().path_and_query().map(|p| p.as_str()),
                    Some("/api/computer/stream?botId=bot-1")
                );
                Ok(resp)
            },
        )
        .await
        .unwrap();
        while let Some(Ok(msg)) = inner_ws.next().await {
            match msg {
                Message::Text(text) => {
                    let _ = inner_ws.send(Message::Text(text)).await;
                }
                Message::Binary(bytes) => {
                    let _ = inner_ws.send(Message::Binary(bytes)).await;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        input.abort();
        output.abort();
    });

    let ws = client
        .open_websocket(
            "/api/computer/stream?botId=bot-1".into(),
            vec![HttpHeader {
                name: "authorization".into(),
                value: "Bearer inner-token".into(),
            }],
        )
        .await
        .unwrap();
    // Dropping the outer caller handle must keep the active WebSocket alive until `ws` closes.
    drop(client);

    ws.send_text("hello-inner".into()).await.unwrap();
    assert_eq!(
        ws.recv().await.unwrap(),
        Some(crate::WsMessage::Text("hello-inner".into()))
    );

    let big = vec![0x5a_u8; 160 * 1024];
    ws.send_binary(big.clone()).await.unwrap();
    assert_eq!(
        ws.recv().await.unwrap(),
        Some(crate::WsMessage::Binary(big))
    );

    ws.close();
    assert!(matches!(ws.recv().await, Err(TransportError::Canceled)));
    tokio::time::timeout(Duration::from_secs(2), server)
        .await
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn inner_websocket_rejects_mismatched_identity_fingerprint() {
    let (cert, _, _) = crate::tests::identity(false);
    let (_, _, other_fingerprint) = crate::tests::identity(false);
    let (client, server) = peer(
        Message::Text(
            json!({
                "protocol": "ork-installation-tls-v1",
                "serverId": SERVER,
                "bindingVersion": 1,
                "keyFingerprint": other_fingerprint,
                "certificate": STANDARD.encode(cert),
            })
            .to_string()
            .into(),
        ),
        other_fingerprint,
    )
    .await;
    assert!(matches!(
        client
            .open_websocket("/api/computer/stream".into(), vec![])
            .await,
        Err(TransportError::InvalidIdentity)
    ));
    server.await.unwrap();
}
