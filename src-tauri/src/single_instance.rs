//! Makes sure only one copy of Pero runs at a time.
//!
//! When a second copy is launched (for example by opening a file from the file
//! manager), it sends its command-line arguments to the running copy and exits.
//!
//! - On Unix (macOS and Linux), it uses a local Unix socket owned by the user.
//! - On Windows, it listens on `127.0.0.1` and stores the port plus a random
//!   token in a private file so other programs cannot send fake requests.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Arguments passed to a second launch of Pero.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LaunchMessage {
    pub cwd: String,
    pub args: Vec<String>,
}

/// Holds the listening socket or port file until the app exits.
pub struct Guard {
    path: PathBuf,
}

impl Drop for Guard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

pub enum Outcome {
    /// This is the running instance; keep the guard alive until exit.
    Primary(Guard),
    /// Arguments were handed to an already-running instance; exit now.
    Forwarded,
    /// Could not bind a listener, so continue without single-instance forwarding.
    Standalone,
}

/// Either forwards `message` to an already-running copy of Pero, or starts
/// listening so future launches forward to this copy.
pub fn start(
    config_dir: &Path,
    message: &LaunchMessage,
    on_launch: impl Fn(LaunchMessage) + Send + 'static,
) -> Outcome {
    platform::start(config_dir, message, Box::new(on_launch))
}

#[cfg(unix)]
mod platform {
    use super::{Guard, LaunchMessage, Outcome};
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        os::unix::{
            fs::PermissionsExt,
            net::{UnixListener, UnixStream},
        },
        path::{Path, PathBuf},
        time::Duration,
    };

    const TIMEOUT: Duration = Duration::from_secs(2);

    fn socket_path(config_dir: &Path) -> PathBuf {
        if let Some(runtime) = std::env::var_os("XDG_RUNTIME_DIR") {
            let dir = PathBuf::from(runtime);
            if dir.is_dir() {
                return dir.join("com.simonpollak.pero.sock");
            }
        }
        let candidate = config_dir.join("instance.sock");
        // Unix socket paths have a ~104-byte limit on macOS.
        if candidate.as_os_str().len() < 100 {
            candidate
        } else {
            std::env::temp_dir().join("com.simonpollak.pero.sock")
        }
    }

    fn try_forward(socket: &Path, message: &LaunchMessage) -> bool {
        let Ok(mut stream) = UnixStream::connect(socket) else {
            return false;
        };
        let _ = stream.set_read_timeout(Some(TIMEOUT));
        let _ = stream.set_write_timeout(Some(TIMEOUT));
        let Ok(mut line) = serde_json::to_string(message) else {
            return false;
        };
        line.push('\n');
        if stream.write_all(line.as_bytes()).is_err() || stream.flush().is_err() {
            return false;
        }
        let mut ack = String::new();
        BufReader::new(stream).read_line(&mut ack).is_ok() && ack.trim() == "ok"
    }

    pub fn start(
        config_dir: &Path,
        message: &LaunchMessage,
        on_launch: Box<dyn Fn(LaunchMessage) + Send + 'static>,
    ) -> Outcome {
        start_at(socket_path(config_dir), message, on_launch)
    }

    pub(super) fn start_at(
        socket: PathBuf,
        message: &LaunchMessage,
        on_launch: Box<dyn Fn(LaunchMessage) + Send + 'static>,
    ) -> Outcome {
        if try_forward(&socket, message) {
            return Outcome::Forwarded;
        }
        if let Some(parent) = socket.parent() {
            let _ = fs::create_dir_all(parent);
        }
        // Remove a stale socket left behind by an earlier crash.
        let _ = fs::remove_file(&socket);
        let Ok(listener) = UnixListener::bind(&socket) else {
            return Outcome::Standalone;
        };
        let _ = fs::set_permissions(&socket, fs::Permissions::from_mode(0o600));
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let _ = stream.set_read_timeout(Some(TIMEOUT));
                let _ = stream.set_write_timeout(Some(TIMEOUT));
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let Ok(launch) = serde_json::from_str::<LaunchMessage>(line.trim()) else {
                    continue;
                };
                let mut writer = &stream;
                let _ = writer.write_all(b"ok\n");
                let _ = writer.flush();
                on_launch(launch);
            }
        });
        Outcome::Primary(Guard { path: socket })
    }
}

#[cfg(not(unix))]
mod platform {
    use super::{Guard, LaunchMessage, Outcome};
    use crate::document::{atomic_write, Access};
    use serde::{Deserialize, Serialize};
    use sha2::{Digest, Sha256};
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        net::{SocketAddr, TcpListener, TcpStream},
        path::Path,
        time::{Duration, SystemTime, UNIX_EPOCH},
    };

    const TIMEOUT: Duration = Duration::from_secs(2);

    #[derive(Serialize, Deserialize)]
    struct Endpoint {
        port: u16,
        token: String,
    }

    #[derive(Serialize, Deserialize)]
    struct SignedLaunch {
        token: String,
        launch: LaunchMessage,
    }

    fn new_token(port: u16) -> String {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let seed = format!("{}-{}-{:p}", std::process::id(), nanos, &port);
        Sha256::digest(seed.as_bytes())
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }

    fn try_forward(info: &Path, message: &LaunchMessage) -> bool {
        let Ok(contents) = fs::read_to_string(info) else {
            return false;
        };
        let Ok(endpoint) = serde_json::from_str::<Endpoint>(&contents) else {
            return false;
        };
        let address = SocketAddr::from(([127, 0, 0, 1], endpoint.port));
        let Ok(mut stream) = TcpStream::connect_timeout(&address, TIMEOUT) else {
            return false;
        };
        let _ = stream.set_read_timeout(Some(TIMEOUT));
        let _ = stream.set_write_timeout(Some(TIMEOUT));
        let signed = SignedLaunch {
            token: endpoint.token,
            launch: message.clone(),
        };
        let Ok(mut line) = serde_json::to_string(&signed) else {
            return false;
        };
        line.push('\n');
        if stream.write_all(line.as_bytes()).is_err() || stream.flush().is_err() {
            return false;
        }
        let mut ack = String::new();
        BufReader::new(stream).read_line(&mut ack).is_ok() && ack.trim() == "ok"
    }

    pub fn start(
        config_dir: &Path,
        message: &LaunchMessage,
        on_launch: Box<dyn Fn(LaunchMessage) + Send + 'static>,
    ) -> Outcome {
        let info = config_dir.join("instance.json");
        if try_forward(&info, message) {
            return Outcome::Forwarded;
        }
        let _ = fs::create_dir_all(config_dir);
        let Ok(listener) = TcpListener::bind(("127.0.0.1", 0)) else {
            return Outcome::Standalone;
        };
        let Ok(port) = listener.local_addr().map(|address| address.port()) else {
            return Outcome::Standalone;
        };
        let token = new_token(port);
        let endpoint = Endpoint {
            port,
            token: token.clone(),
        };
        let Ok(bytes) = serde_json::to_vec(&endpoint) else {
            return Outcome::Standalone;
        };
        if atomic_write(&info, &bytes, None, Access::Private).is_err() {
            return Outcome::Standalone;
        }
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let _ = stream.set_read_timeout(Some(TIMEOUT));
                let _ = stream.set_write_timeout(Some(TIMEOUT));
                let mut reader = BufReader::new(&stream);
                let mut line = String::new();
                if reader.read_line(&mut line).is_err() {
                    continue;
                }
                let Ok(signed) = serde_json::from_str::<SignedLaunch>(line.trim()) else {
                    continue;
                };
                if signed.token != token {
                    continue;
                }
                let mut writer = &stream;
                let _ = writer.write_all(b"ok\n");
                let _ = writer.flush();
                on_launch(signed.launch);
            }
        });
        Outcome::Primary(Guard { path: info })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};
    use tempfile::tempdir;

    #[test]
    fn second_launch_forwards_arguments_to_first_instance() {
        let directory = tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let first = LaunchMessage {
            cwd: "/first".into(),
            args: Vec::new(),
        };
        let second = LaunchMessage {
            cwd: "/second".into(),
            args: vec!["note.md".into()],
        };

        #[cfg(unix)]
        let primary = platform::start_at(
            directory.path().join("pero.sock"),
            &first,
            Box::new(move |message| {
                let _ = tx.send(message);
            }),
        );
        #[cfg(not(unix))]
        let primary = start(directory.path(), &first, move |message| {
            let _ = tx.send(message);
        });
        let Outcome::Primary(_guard) = primary else {
            panic!("first launch should become primary");
        };

        #[cfg(unix)]
        let forwarded = platform::start_at(
            directory.path().join("pero.sock"),
            &second,
            Box::new(|_| {}),
        );
        #[cfg(not(unix))]
        let forwarded = start(directory.path(), &second, |_| {});
        assert!(matches!(forwarded, Outcome::Forwarded));

        let received = rx.recv_timeout(Duration::from_secs(2)).unwrap();
        assert_eq!(received, second);
    }
}
