#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::env;
use std::fs;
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

fn pick_port() -> u16 {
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
    let addr: SocketAddr = format!("127.0.0.1:{}", port).parse().unwrap();
    let start = Instant::now();
    while start.elapsed() < timeout {
        if TcpStream::connect_timeout(&addr, Duration::from_millis(180)).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(120));
    }
    false
}

fn resolve_app_root() -> PathBuf {
    if let Ok(exe) = env::current_exe() {
        if let Some(dir) = exe.parent() {
            // If launched from shell-rs/target/release, walk up to workspace root containing dist/server/index.js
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
    let mut cmd = Command::new("node");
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

    let port = pick_port();
    let mut child = spawn_node_server(&app_root, port);
    let _ready = wait_for_server(port, Duration::from_secs(10));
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
                // Drop WebView before Window and terminate Node server cleanly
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
