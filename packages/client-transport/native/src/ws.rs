// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

use std::sync::Arc;

use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use tokio::io::DuplexStream;
use tokio::sync::Mutex;
use tokio::task::AbortHandle;
use tokio_rustls::client::TlsStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;
use tokio_util::sync::CancellationToken;

use crate::{InstallationConnection, TransportError};

pub(crate) type InnerSocket = WebSocketStream<TlsStream<DuplexStream>>;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum WsMessage {
    Text(String),
    Binary(Vec<u8>),
}

/// An inner WebSocket stream carried inside the pinned TLS 1.3 installation tunnel.
pub struct InstallationWebSocket {
    connection: Arc<InstallationConnection>,
    sink: Mutex<SplitSink<InnerSocket, Message>>,
    stream: Mutex<SplitStream<InnerSocket>>,
    canceled: CancellationToken,
    drivers: std::sync::Mutex<Vec<AbortHandle>>,
}

impl Drop for InstallationWebSocket {
    fn drop(&mut self) {
        self.close();
    }
}

impl InstallationWebSocket {
    pub(crate) fn new(
        connection: Arc<InstallationConnection>,
        socket: InnerSocket,
        canceled: CancellationToken,
        drivers: Vec<AbortHandle>,
    ) -> Self {
        let (sink, stream) = socket.split();
        Self {
            connection,
            sink: Mutex::new(sink),
            stream: Mutex::new(stream),
            canceled,
            drivers: std::sync::Mutex::new(drivers),
        }
    }

    pub async fn send_text(&self, text: String) -> Result<(), TransportError> {
        if self.canceled.is_cancelled() {
            return Err(TransportError::Canceled);
        }
        tokio::select! {
            biased;
            _ = self.canceled.cancelled() => Err(TransportError::Canceled),
            result = async {
                self.sink
                    .lock()
                    .await
                    .send(Message::Text(text.into()))
                    .await
            } => result.map_err(|_| TransportError::Closed),
        }
    }

    pub async fn send_binary(&self, bytes: Vec<u8>) -> Result<(), TransportError> {
        if self.canceled.is_cancelled() {
            return Err(TransportError::Canceled);
        }
        tokio::select! {
            biased;
            _ = self.canceled.cancelled() => Err(TransportError::Canceled),
            result = async {
                self.sink
                    .lock()
                    .await
                    .send(Message::Binary(bytes.into()))
                    .await
            } => result.map_err(|_| TransportError::Closed),
        }
    }

    pub async fn recv(&self) -> Result<Option<WsMessage>, TransportError> {
        let mut stream = self.stream.lock().await;
        loop {
            if self.canceled.is_cancelled() {
                return Err(TransportError::Canceled);
            }
            let next = tokio::select! {
                biased;
                _ = self.canceled.cancelled() => return Err(TransportError::Canceled),
                item = stream.next() => item,
            };
            match next {
                Some(Ok(Message::Text(text))) => {
                    return Ok(Some(WsMessage::Text(text.to_string())))
                }
                Some(Ok(Message::Binary(bytes))) => {
                    return Ok(Some(WsMessage::Binary(bytes.to_vec())));
                }
                Some(Ok(Message::Ping(payload))) => {
                    let pong = tokio::select! {
                        biased;
                        _ = self.canceled.cancelled() => return Err(TransportError::Canceled),
                        res = async { self.sink.lock().await.send(Message::Pong(payload)).await } => res,
                    };
                    if pong.is_err() {
                        return Ok(None);
                    }
                }
                Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                Some(Ok(Message::Close(_))) | None => return Ok(None),
                Some(Err(_)) => return Err(TransportError::Closed),
            }
        }
    }

    pub fn close(&self) {
        self.canceled.cancel();
        self.connection.cancel();
        if let Ok(mut drivers) = self.drivers.lock() {
            for handle in drivers.drain(..) {
                handle.abort();
            }
        }
    }
}
