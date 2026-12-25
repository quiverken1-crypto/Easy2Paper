#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use std::collections::HashMap;
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoopBuilder};
use tao::window::{Window, WindowBuilder, WindowId};
use wry::{WebContext, WebView, WebViewBuilder};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// IMPORTANT: `webview` MUST be declared before `window` so Rust drops WebView2 before destroying HWND!
struct CaptureWindow {
    webview: WebView,
    window: Window,
}

#[derive(Debug, Clone)]
enum AppEvent {
    OpenCapture {
        paper_id: String,
        url: String,
        title: String,
    },
    CaptureCompleted {
        window_id: WindowId,
    },
}

#[derive(Debug, Deserialize)]
struct IpcMessage {
    action: String,
    #[serde(rename = "paperId")]
    paper_id: Option<String>,
    url: Option<String>,
    title: Option<String>,
}

fn is_easy2paper_alive(port: u16) -> bool {
    let addr: SocketAddr = match format!("127.0.0.1:{}", port).parse() {
        Ok(a) => a,
        Err(_) => return false,
    };
    let mut stream = match TcpStream::connect_timeout(&addr, Duration::from_millis(200)) {
        Ok(s) => s,
        Err(_) => return false,
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(350)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(250)));
    if stream
        .write_all(b"GET /api/health HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
        .is_err()
    {
        return false;
    }
    let mut buf = [0u8; 512];
    match stream.read(&mut buf) {
        Ok(n) if n > 0 => {
            let body = String::from_utf8_lossy(&buf[..n]);
            body.contains("\"ok\":true") && body.contains("libraryDir")
        }
        _ => false,
    }
}

fn pick_free_port() -> u16 {
    if TcpListener::bind("127.0.0.1:37891").is_ok() {
        return 37891;
    }
    if let Ok(listener) = TcpListener::bind("127.0.0.1:0") {
        if let Ok(addr) = listener.local_addr() {
            return addr.port();
        }
    }
    37891
}

fn wait_for_server(port: u16, timeout: Duration) -> bool {
    let start = Instant::now();
    while start.elapsed() < timeout {
        if is_easy2paper_alive(port) {
            return true;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    false
}

fn open_url_in_default_browser(url: &str) {
    if !url.starts_with("http://") && !url.starts_with("https://") {
        return;
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd.exe");
        cmd.args(["/c", "start", "", url])
            .creation_flags(CREATE_NO_WINDOW);
        let _ = cmd.spawn();
    }
    #[cfg(not(windows))]
    {
        let _ = Command::new("xdg-open").arg(url).spawn();
    }
}

fn resolve_node_binary() -> PathBuf {
    let fallback = PathBuf::from(r"C:\Program Files\nodejs\node.exe");
    if fallback.exists() {
        return fallback;
    }
    PathBuf::from("node")
}

fn resolve_app_root() -> PathBuf {
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            if dir.join("dist").join("server").join("index.js").exists() {
                return dir.to_path_buf();
            }
            let mut cur = dir.to_path_buf();
            for _ in 0..4 {
                if cur.join("dist").join("server").join("index.js").exists() {
                    return cur;
                }
                if !cur.pop() {
                    break;
                }
            }
            return dir.to_path_buf();
        }
    }
    env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn spawn_node_server(app_root: &PathBuf, port: u16) -> Option<Child> {
    let entry = app_root.join("dist").join("server").join("index.js");
    if !entry.exists() {
        return None;
    }
    let node_bin = resolve_node_binary();
    let mut cmd = Command::new(node_bin);
    cmd.arg("--no-warnings")
        .arg(&entry)
        .current_dir(app_root)
        .env("EASY2PAPER_ROOT", app_root)
        .env("EASY2PAPER_PORT", port.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.spawn().ok()
}

fn kill_child(child: &mut Option<Child>) {
    if let Some(mut c) = child.take() {
        let _ = c.kill();
        let _ = c.wait();
    }
}

fn sanitize_paper_id(id: &str) -> String {
    id.chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .collect()
}

fn main() {
    let app_root = resolve_app_root();
    let webview_dir = app_root.join("data").join("webview");
    let inbox_dir = app_root.join("data").join("inbox");
    let _ = fs::create_dir_all(&webview_dir);
    let _ = fs::create_dir_all(&inbox_dir);

    let (port, mut child) = if is_easy2paper_alive(37891) {
        (37891, None)
    } else {
        let p = pick_free_port();
        let c = spawn_node_server(&app_root, p);
        let _ready = wait_for_server(p, Duration::from_secs(10));
        (p, c)
    };
    let url = format!("http://127.0.0.1:{}", port);

    let event_loop = EventLoopBuilder::<AppEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    let main_window = WindowBuilder::new()
        .with_title("Easy2Paper — 开源文献桥接与阅读工作台")
        .with_inner_size(LogicalSize::new(1360.0, 860.0))
        .with_min_inner_size(LogicalSize::new(960.0, 620.0))
        .build(&event_loop)
        .expect("Failed to create Easy2Paper window");
    let main_window_id = main_window.id();

    let mut web_context = WebContext::new(Some(webview_dir));
    let ipc_proxy = proxy.clone();
    let mut main_webview: Option<WebView> = Some(
        WebViewBuilder::with_web_context(&mut web_context)
            .with_url(&url)
            .with_ipc_handler(move |req| {
                let body = req.body();
                if let Ok(msg) = serde_json::from_str::<IpcMessage>(body) {
                    if msg.action == "open_capture" {
                        if let Some(target_url) = msg.url {
                            if target_url.starts_with("http://")
                                || target_url.starts_with("https://")
                            {
                                let _ = ipc_proxy.send_event(AppEvent::OpenCapture {
                                    paper_id: sanitize_paper_id(
                                        msg.paper_id.as_deref().unwrap_or(""),
                                    ),
                                    url: target_url,
                                    title: msg
                                        .title
                                        .unwrap_or_else(|| "浏览器捕获下载".to_string()),
                                });
                            }
                        }
                    }
                }
            })
            .with_new_window_req_handler(|target_url| {
                if target_url.starts_with("http://") || target_url.starts_with("https://") {
                    open_url_in_default_browser(&target_url);
                }
                false
            })
            .build(&main_window)
            .expect("Failed to initialize WebView2"),
    );

    let mut capture_windows: HashMap<WindowId, CaptureWindow> = HashMap::new();

    event_loop.run(move |event, event_loop_target, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::UserEvent(AppEvent::OpenCapture {
                paper_id,
                url: capture_url,
                title,
            }) => {
                let short_title: String = title.chars().take(48).collect();
                let child_win = match WindowBuilder::new()
                    .with_title(&format!("Easy2Paper 捕获下载 — {}（完成后自动入库）", short_title))
                    .with_inner_size(LogicalSize::new(1080.0, 760.0))
                    .with_min_inner_size(LogicalSize::new(720.0, 480.0))
                    .build(event_loop_target)
                {
                    Ok(w) => w,
                    Err(_) => return,
                };
                let child_id = child_win.id();
                let inbox_clone = inbox_dir.clone();
                let pid_clone = paper_id.clone();
                let done_proxy = proxy.clone();

                let child_wv = WebViewBuilder::with_web_context(&mut web_context)
                    .with_url(&capture_url)
                    .with_download_started_handler(move |_dl_url, dest_path| {
                        let _ = fs::create_dir_all(&inbox_clone);
                        let orig_name = dest_path
                            .file_name()
                            .and_then(|s| s.to_str())
                            .unwrap_or("captured.pdf")
                            .to_string();
                        let fname = if pid_clone.is_empty() {
                            orig_name
                        } else {
                            format!("{}__{}", pid_clone, orig_name)
                        };
                        *dest_path = inbox_clone.join(fname);
                        true
                    })
                    .with_download_completed_handler(move |_dl_url, _path, success| {
                        if success {
                            let _ = done_proxy.send_event(AppEvent::CaptureCompleted {
                                window_id: child_id,
                            });
                        }
                    })
                    .build(&child_win);

                if let Ok(wv) = child_wv {
                    capture_windows.insert(
                        child_id,
                        CaptureWindow {
                            webview: wv,
                            window: child_win,
                        },
                    );
                }
            }
            Event::UserEvent(AppEvent::CaptureCompleted { window_id }) => {
                // Close capture window once WebView2 completes downloading into data/inbox/
                if let Some(cw) = capture_windows.remove(&window_id) {
                    drop(cw.webview);
                    drop(cw.window);
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == main_window_id {
                    capture_windows.clear();
                    drop(main_webview.take());
                    kill_child(&mut child);
                    *control_flow = ControlFlow::Exit;
                } else if let Some(cw) = capture_windows.remove(&window_id) {
                    drop(cw.webview);
                    drop(cw.window);
                }
            }
            Event::LoopDestroyed => {
                capture_windows.clear();
                drop(main_webview.take());
                kill_child(&mut child);
            }
            _ => {}
        }
    });
}
