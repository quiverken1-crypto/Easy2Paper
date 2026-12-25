#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};
use tao::dpi::LogicalSize;
use tao::event::{Event, WindowEvent};
use tao::event_loop::{ControlFlow, EventLoop};
use tao::window::WindowBuilder;
use wry::{WebContext, WebView, WebViewBuilder};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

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
        cmd.args(["/c", "start", "", url]).creation_flags(CREATE_NO_WINDOW);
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

fn main() {
    let app_root = resolve_app_root();
    let webview_dir = app_root.join("data").join("webview");
    let _ = fs::create_dir_all(&webview_dir);

    // Reuse an already-running Easy2Paper server on 37891 without killing it on exit
    let (port, mut child) = if is_easy2paper_alive(37891) {
        (37891, None)
    } else {
        let p = pick_free_port();
        let c = spawn_node_server(&app_root, p);
        let _ready = wait_for_server(p, Duration::from_secs(10));
        (p, c)
    };
    let url = format!("http://127.0.0.1:{}", port);

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Easy2Paper — 开源文献桥接与阅读工作台")
        .with_inner_size(LogicalSize::new(1360.0, 860.0))
        .with_min_inner_size(LogicalSize::new(960.0, 620.0))
        .build(&event_loop)
        .expect("Failed to create Easy2Paper window");

    let mut web_context = WebContext::new(Some(webview_dir));
    // IMPORTANT: Keep `webview` in Option so we drop it explicitly BEFORE `window` is destroyed!
    let mut webview: Option<WebView> = Some(
        WebViewBuilder::with_web_context(&mut web_context)
            .with_url(&url)
            .with_new_window_req_handler(|target_url| {
                if target_url.starts_with("http://") || target_url.starts_with("https://") {
                    open_url_in_default_browser(&target_url);
                }
                false
            })
            .build(&window)
            .expect("Failed to initialize WebView2"),
    );

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        match event {
            Event::WindowEvent {
                event: WindowEvent::CloseRequested,
                ..
            } => {
                // Drop WebView before Window and terminate owned Node server cleanly
                drop(webview.take());
                kill_child(&mut child);
                *control_flow = ControlFlow::Exit;
            }
            Event::LoopDestroyed => {
                drop(webview.take());
                kill_child(&mut child);
            }
            _ => {}
        }
    });
}
