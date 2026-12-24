mod audio;

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::env;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use tiny_http::{Method, Request, Server, StatusCode};

type Error = Box<dyn std::error::Error + Send + Sync>;
type Res<T> = Result<T, Error>;

struct Job {
    id: u64,
    owner: &'static str,
    action: String,
    phase: String,
    pid: Option<u32>,
    logs: VecDeque<String>,
    result: Value,
    // A render can finish and another client can take the slot between polls.
    // Keep only recent status data, never the request (which may contain secrets).
    previous: VecDeque<(u64, Value)>,
}
struct App {
    home: PathBuf,
    model_home: Option<ModelHome>,
    engine: PathBuf,
    job: Mutex<Job>,
    token: String,
    origin: String,
}
// tiny_http 0.12 assigns one reader to each persistent connection. A burst
// of sockets can queue behind idle browser keep-alives before a request even
// reaches incoming_requests(). Its Response API drops the Connection header,
// so use its writer API to make each loopback response explicitly one-shot.
// All header values are constants or numbers, never request strings.
fn send_response(
    req: Request,
    code: u16,
    mime: &'static str,
    size: u64,
    body: impl Read,
    audio: Option<(u64, u64, u64)>,
) -> std::io::Result<()> {
    let head_only = req.method() == &Method::Head;
    let mut out = req.into_writer();
    let reason = StatusCode(code).default_reason_phrase();
    write!(
        out,
        "HTTP/1.1 {code} {reason}\r\n\
         Connection: close\r\n\
         Content-Length: {size}\r\n\
         Content-Type: {mime}\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Cache-Control: no-store\r\n\
         Referrer-Policy: no-referrer\r\n\
         Content-Security-Policy: default-src 'self'; style-src 'self'; script-src 'self'; \
         img-src 'self' data:; media-src 'self'; connect-src 'self'; object-src 'none'; \
         frame-ancestors 'none'; base-uri 'none'\r\n"
    )?;
    if let Some((start, end, len)) = audio {
        write!(out, "Accept-Ranges: bytes\r\n")?;
        if code == 206 {
            write!(out, "Content-Range: bytes {start}-{end}/{len}\r\n")?;
        }
    }
    write!(out, "\r\n")?;
    if !head_only {
        std::io::copy(&mut body.take(size), &mut out)?;
    }
    out.flush()
}
fn answer(req: Request, code: u16, mime: &'static str, bytes: impl AsRef<[u8]>) {
    let data = bytes.as_ref();
    let _ = send_response(req, code, mime, data.len() as u64, data, None);
}
fn json_resp(req: Request, value: Value) {
    answer(
        req,
        200,
        "application/json",
        serde_json::to_vec(&value).unwrap(),
    );
}
fn request_header<'a>(req: &'a Request, name: &str) -> Option<&'a str> {
    req.headers()
        .iter()
        .find(|x| x.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str())
}
fn json_body(req: &mut Request) -> Res<Value> {
    let mut body = Vec::new();
    req.as_reader().take(262145).read_to_end(&mut body)?;
    if body.len() > 262144 {
        return Err("The request is too large.".into());
    }
    Ok(serde_json::from_slice(&body)?)
}
fn local_data() -> PathBuf {
    if let Some(p) = env::var_os("VM_DATA") {
        return PathBuf::from(p);
    }
    let home = PathBuf::from(env::var_os("HOME").unwrap_or_else(|| ".".into()));
    if cfg!(target_os = "macos") {
        home.join("Library/Application Support/Voice Map")
    } else {
        env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join(".local/share"))
            .join("voice-map")
    }
}
fn engine_path() -> Res<PathBuf> {
    let exe = env::current_exe()?;
    let dir = exe.parent().unwrap();
    let mut paths = Vec::new();
    if let Some(p) = env::var_os("VM_ENGINE") {
        paths.push(p.into());
    }
    paths.extend([
        dir.join("../Resources/engine"),
        dir.join("engine"),
        dir.join("../lib/voice-map/engine"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("engine"),
    ]);
    for p in paths {
        if p.join("runtime.sh").is_file() {
            return Ok(p.canonicalize()?);
        }
    }
    Err("The Voice Map engine was not found.".into())
}
fn open_target(target: &str) -> Res<()> {
    let program = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    Command::new(program)
        .arg(target)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()?;
    Ok(())
}
fn picker(kind: &str) -> Res<Vec<String>> {
    if !["file", "files", "folder"].contains(&kind) {
        return Err("Invalid selection type.".into());
    }
    let mut cmd = if cfg!(target_os = "macos") {
        let mut c = Command::new("osascript");
        let script=match kind {
            "files"=>"set xs to choose file with multiple selections allowed\nset out to \"\"\nrepeat with x in xs\nset out to out & POSIX path of x & linefeed\nend repeat\nreturn out",
            "folder"=>"POSIX path of (choose folder)",
            _=>"POSIX path of (choose file)",
        };
        c.args(["-e", script]);
        c
    } else {
        let mut c = Command::new("zenity");
        c.arg("--file-selection");
        if kind == "files" {
            c.args(["--multiple", "--separator=\n"]);
        } else if kind == "folder" {
            c.arg("--directory");
        }
        c
    };
    let out = cmd.output()?;
    if !out.status.success() {
        return Ok(Vec::new());
    }
    Ok(String::from_utf8(out.stdout)?
        .lines()
        .filter(|l| !l.is_empty())
        .map(str::to_owned)
        .collect())
}
struct ModelHome {
    path: PathBuf,
    identity: String,
}
impl ModelHome {
    fn identity(path: &Path) -> Res<String> {
        let meta = fs::symlink_metadata(path)?;
        if !path.is_absolute()
            || path.parent().is_none()
            || !meta.is_dir()
            || meta.permissions().readonly()
            || path.canonicalize()? != path
        {
            return Err("Choose a writable model folder without symbolic links.".into());
        }
        fs::read_dir(path)?;
        for dir in ["models", "assets"] {
            match fs::symlink_metadata(path.join(dir)) {
                Ok(m) if m.is_dir() => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                _ => return Err("Invalid model storage directory.".into()),
            }
        }
        Ok(format!("{}:{}", meta.dev(), meta.ino()))
    }

    fn check(&self) -> Res<()> {
        if Self::identity(&self.path).ok().as_ref() != Some(&self.identity) {
            return Err("Reconnect the selected model drive or choose a new folder.".into());
        }
        Ok(())
    }
}

// Only expose the fixed RVC schema from a removable volume. The worker rechecks
// the checkpoint and its content-derived ID before loading the voice.
fn external_voice(entry: &fs::DirEntry) -> Option<Value> {
    let id = entry.file_name().into_string().ok()?;
    if id.len() != 16
        || !id
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        || !entry.file_type().ok()?.is_dir()
    {
        return None;
    }
    let folder = entry.path();
    const LIMIT: u64 = 2 * 1024 * 1024 * 1024;
    let weight = fs::symlink_metadata(folder.join("voice.pth")).ok()?;
    if !weight.is_file() || !(1..=LIMIT).contains(&weight.len()) {
        return None;
    }
    let index = match fs::symlink_metadata(folder.join("voice.index")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
        Ok(m) if m.is_file() && (1..=LIMIT).contains(&m.len()) => true,
        _ => return None,
    };
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(folder.join("model.json"))
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > 32768 {
        return None;
    }
    let data: Value = serde_json::from_reader(BufReader::new(file).take(32768)).ok()?;
    let name = data["name"].as_str()?;
    let origin = data["origin"].as_str()?;
    if data["id"].as_str()? != id
        || data["type"] != "RVC"
        || data["index"].as_bool()? != index
        || name.trim().is_empty()
        || name.chars().count() > 100
        || origin.chars().count() > 1024
    {
        return None;
    }
    Some(json!({"id":id,"type":"RVC","name":name,"index":index,"origin":origin}))
}

fn models(app: &App) -> Res<Vec<Value>> {
    let mut v = Vec::new();
    if let Some(root) = &app.model_home {
        root.check()?;
        match fs::read_dir(root.path.join("models")) {
            Ok(entries) => {
                for entry in entries {
                    if let Some(voice) = external_voice(&entry?) {
                        v.push(voice);
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        }
    } else if let Ok(entries) = fs::read_dir(app.home.join("models")) {
        for entry in entries.flatten() {
            if let Ok(bytes) = fs::read(entry.path().join("model.json")) {
                if let Ok(data) = serde_json::from_slice(&bytes) {
                    v.push(data);
                }
            }
        }
    }
    v.sort_by_key(|x: &Value| x["name"].as_str().unwrap_or("").to_lowercase());
    Ok(v)
}
impl Job {
    fn snapshot(&self) -> Value {
        json!({"id":self.id,"owner":self.owner,"action":self.action,
            "phase":self.phase,"logs":self.logs,"result":self.result})
    }

    fn status(&self, query: &str) -> Option<Value> {
        if query.is_empty() {
            return Some(self.snapshot());
        }
        let id = query.strip_prefix("id=")?.parse::<u64>().ok()?;
        if id == self.id {
            Some(self.snapshot())
        } else {
            self.previous
                .iter()
                .find(|(key, _)| *key == id)
                .map(|(_, v)| v.clone())
        }
    }
}
fn store_log(app: &App, id: u64, text: String) {
    let mut j = app.job.lock().unwrap();
    if j.id != id {
        return;
    }
    if let Some(result) = text.strip_prefix("VM_RESULT ") {
        if let Ok(v) = serde_json::from_str(result) {
            j.result = v;
            return;
        }
    }
    let line = text.strip_prefix("VM ").unwrap_or(&text).trim();
    if !line.is_empty() {
        if j.logs.len() >= 160 {
            j.logs.pop_front();
        }
        j.logs.push_back(line.chars().take(1000).collect());
    }
}
fn compute_devices(engine: &Path) -> Value {
    fn command(program: &str, args: &[&str]) -> Option<String> {
        let output = Command::new(program).args(args).output().ok()?;
        let text = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        (output.status.success() && !text.is_empty()).then_some(text)
    }
    let apple = cfg!(all(target_os = "macos", target_arch = "aarch64"));
    let chip = if apple {
        command("sysctl", &["-n", "machdep.cpu.brand_string"])
    } else {
        fs::read_to_string("/proc/cpuinfo").ok().and_then(|s| {
            s.lines()
                .find(|l| l.starts_with("model name"))
                .and_then(|l| l.split_once(':'))
                .map(|(_, v)| v.trim().to_owned())
        })
    }
    .unwrap_or_else(|| std::env::consts::ARCH.to_string());
    let gpu = if apple {
        let route = engine.join("vm-metal-check");
        let device = route.to_str()
            .and_then(|path| command(path, &[]))
            .unwrap_or_else(|| "CPU · could not verify Metal support".into());
        format!("AI Fill and music · {device}. RVC uses its own Metal settings.")
    } else if let Some(name) = command("nvidia-smi", &["--query-gpu=name", "--format=csv,noheader"])
    {
        format!("{name} · CUDA for RVC and compatible ONNX models, Vulkan for music synthesis")
    } else {
        "GGML probes compatible Vulkan devices; CPU is available for synthesis".to_string()
    };
    let npu = if apple {
        "Core ML can place MIDI transcription operations on the Apple Neural Engine, GPU or CPU"
    } else if Path::new("/dev/accel").is_dir() {
        "Accelerator interface detected. MIDI transcription probes an OpenVINO NPU and falls back when a graph is unsupported"
    } else {
        "No supported NPU interface detected"
    };
    json!({"CPU":chip,"GPU":gpu,"Neural accelerator":npu,"CPU stages":"File decoding, loudness processing, speaker-turn analysis, vocal isolation and neural narration"})
}
// ExFAT device and inode numbers can change after reconnection. Match the
// persistent marker used by Electron, then pin device and inode for one job.
const PROJECT_MARKER: &str = ".voice-map-folder-id";
const PROJECT_MISSING: &str = "Reconnect the selected project drive or choose a project folder again.";

fn project_marker(dir: &Path) -> Res<String> {
    let mut id = String::new();
    let file = OpenOptions::new().read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(dir.join(PROJECT_MARKER))?;
    if !file.metadata()?.is_file() {
        return Err(PROJECT_MISSING.into());
    }
    file.take(37).read_to_string(&mut id)?;
    if id.len() != 36 || !id.bytes().enumerate().all(|(i,b)|
        if matches!(i,8|13|18|23) { b == b'-' } else { b.is_ascii_hexdigit() })
    {
        return Err(PROJECT_MISSING.into());
    }
    Ok(id)
}

fn check_project(dir: &Path, id: Option<&str>) -> Res<()> {
    if !dir.is_absolute() || dir.parent().is_none() || !dir.is_dir() {
        return Err(PROJECT_MISSING.into());
    }
    if let Some(expected) = id {
        if dir.canonicalize().ok().as_deref() != Some(dir)
            || project_marker(dir).ok().as_deref() != Some(expected)
        {
            return Err(PROJECT_MISSING.into());
        }
    }
    Ok(())
}

// Only an explicit folder selection may create a marker. Ordinary job
// submissions and saves never recreate a missing external directory.
fn choose_project(data: &Value) -> Res<Value> {
    let selected = Path::new(data["project"].as_str().ok_or("Select a project folder.")?);
    check_project(selected, data["projectId"].as_str())?;
    let dir = selected.canonicalize()?;
    check_project(&dir, None)?;
    if data["projectId"].as_str().is_none() {
        let marker = dir.join(PROJECT_MARKER);
        match OpenOptions::new().create_new(true).write(true).mode(0o600).open(marker) {
            Ok(mut file) => {
                let mut bytes = [0u8; 16];
                File::open("/dev/urandom")?.read_exact(&mut bytes)?;
                bytes[6] = 0x40 | (bytes[6] & 15);
                bytes[8] = 0x80 | (bytes[8] & 63);
                for (i,b) in bytes.iter().enumerate() {
                    if matches!(i,4|6|8|10) { file.write_all(b"-")?; }
                    write!(file,"{b:02x}")?;
                }
                file.sync_all()?;
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.into()),
        }
    }
    let id = project_marker(&dir)?;
    Ok(json!({"project":dir, "projectId":id, "available":true}))
}

fn start(app: Arc<App>, mut val: Value) -> Res<Value> {
    let action = val["action"]
        .as_str()
        .ok_or("Choose an operation.")?
        .to_owned();
    if ![
        "split", "pixit", "collect", "train", "import", "search", "detail", "download", "map",
        "mix", "recipe", "market", "lyrics",
    ]
    .contains(&action.as_str())
    {
        return Err("Unknown operation.".into());
    }
    let owner = match val.as_object_mut().and_then(|o| o.remove("owner")) {
        Some(v) if v == "mixer" => "mixer",
        _ => "production",
    };
    let token = val
        .as_object_mut()
        .and_then(|o| o.remove("token"))
        .and_then(|x| x.as_str().map(str::to_owned));
    let mut j = app.job.lock().unwrap();
    if j.pid.is_some() {
        return Err("Another job is running. Wait for it or stop it in Activity.".into());
    }
    let id = j.id + 1;
    let mut cmd = Command::new("/bin/bash");
    cmd.arg(app.engine.join("runtime.sh"))
        .arg(&action)
        .env("VM_DATA", &app.home)
        .env("VM_EXE", env::current_exe()?)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .process_group(0);
    for key in ["VM_PROJECT_PATH", "VM_PROJECT_ID", "VM_PROJECT_DEVICE"] {
        cmd.env_remove(key);
    }
    if matches!(action.as_str(), "split" | "pixit" | "map" | "mix" | "recipe" | "collect" | "train") {
        if let Some(path) = val["project"].as_str() {
            let dir = PathBuf::from(path);
            let id = val["projectId"].as_str();
            if id.is_none() && dir == app.home.join("Projects").join("VoiceMap") {
                fs::create_dir_all(&dir)?;
            }
            check_project(&dir, id)?;
            let dir = dir.canonicalize()?;
            let metadata = dir.metadata()?;
            cmd.env("VM_PROJECT_PATH", &dir)
                .env("VM_PROJECT_DEVICE", format!("{}:{}", metadata.dev(), metadata.ino()));
            if let Some(marker) = id {
                cmd.env("VM_PROJECT_ID", marker);
            }
        }
    }
    // Storage metadata is kept out of render parameters and cache keys.
    if let Some(fields) = val.as_object_mut() { fields.remove("projectId"); }
    if let Some(root) = &app.model_home {
        root.check()?;
        cmd.env("VM_MODEL_HOME", &root.path)
            .env("VM_MODEL_ID", &root.identity);
    }
    if let Some(t) = token.filter(|x| !x.is_empty()) {
        cmd.env("HF_TOKEN", t);
    }
    let mut child = cmd.spawn()?;
    let pid = child.id();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let mut input = child.stdin.take().unwrap();
    let mut previous = std::mem::take(&mut j.previous);
    if j.id != 0 {
        previous.push_front((j.id, j.snapshot()));
        previous.truncate(8);
    }
    *j = Job {
        id,
        owner,
        previous,
        action,
        phase: "running".into(),
        pid: Some(pid),
        logs: VecDeque::new(),
        result: Value::Null,
    };
    drop(j);
    let watch = app.clone();
    thread::spawn(move || {
        let mut readers = vec![];
        for stream in [Box::new(stdout) as Box<dyn Read + Send>, Box::new(stderr)] {
            let a = watch.clone();
            readers.push(thread::spawn(move || {
                for line in BufReader::new(stream).lines().map_while(Result::ok) {
                    store_log(&a, id, line);
                }
            }));
        }
        let bytes = serde_json::to_vec(&val).unwrap();
        let _ = input.write_all(&bytes);
        drop(input);
        let status = child.wait();
        for r in readers {
            let _ = r.join();
        }
        let mut job = watch.job.lock().unwrap();
        if job.id == id {
            job.pid = None;
            job.phase = if job.phase == "stopping" {
                "cancelled"
            } else if status.is_ok_and(|s| s.success()) && !job.result.is_null() {
                "done"
            } else {
                "error"
            }
            .into();
        }
    });
    Ok(json!({"id":id}))
}
fn stop(app: &App, id: Option<u64>) -> Res<()> {
    let mut job = app.job.lock().unwrap();
    if id.is_some_and(|id| id != job.id) {
        return Err("This job is no longer active.".into());
    }
    if let Some(pid) = job.pid {
        job.phase = "stopping".into();
        unsafe {
            libc::kill(-(pid as i32), libc::SIGTERM);
        }
    }
    Ok(())
}
fn decode_component(s: &str) -> Option<String> {
    let bytes = s.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let pair = s.get(i + 1..i + 3)?;
            out.push(u8::from_str_radix(pair, 16).ok()?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}
fn serve_audio(req: Request, path: &str) {
    let path = Path::new(path);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    let mime = match ext.as_str() {
        "wav" | "wave" => "audio/wav",
        "flac" => "audio/flac",
        "mp3" => "audio/mpeg",
        "m4a" | "mp4" => "audio/mp4",
        "ogg" | "opus" => "audio/ogg",
        "webm" => "audio/webm",
        "aiff" | "aif" => "audio/aiff",
        _ => {
            answer(req, 415, "text/plain", vec![]);
            return;
        }
    };
    let Ok(mut file) = File::open(path) else {
        answer(req, 404, "text/plain", vec![]);
        return;
    };
    let Ok(meta) = file.metadata() else {
        return;
    };
    let len = meta.len();
    let range = request_header(&req, "Range")
        .and_then(|v| v.strip_prefix("bytes="))
        .and_then(|v| v.split_once('-'))
        .and_then(|(a, b)| {
            Some((
                a.parse::<u64>().ok()?,
                b.parse::<u64>()
                    .unwrap_or(len.saturating_sub(1))
                    .min(len.saturating_sub(1)),
            ))
        });
    let (a, b) = range.unwrap_or((0, len.saturating_sub(1)));
    if len == 0 || a > b || a >= len {
        answer(req, 416, "text/plain", vec![]);
        return;
    }
    let _ = file.seek(SeekFrom::Start(a));
    let size = b - a + 1;
    let status = if range.is_some() { 206 } else { 200 };
    let _ = send_response(req, status, mime, size, file, Some((a, b, len)));
}
fn record(req: &mut Request, app: &App, extension: &str) -> Res<Value> {
    if !matches!(extension, "webm" | "m4a" | "ogg" | "wav") {
        return Err("Unsupported microphone recording format.".into());
    }
    let dir = app.home.join("Recordings");
    fs::create_dir_all(&dir)?;
    let mut random = [0u8; 8];
    File::open("/dev/urandom")?.read_exact(&mut random)?;
    let id = u64::from_ne_bytes(random);
    let stem = format!("mic-{id:016x}");
    let target = dir.join(format!("{stem}.{extension}"));
    let temp = dir.join(format!("{stem}.partial"));
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .mode(0o600)
        .open(&temp)?;
    let limit = 256u64 * 1024 * 1024;
    let save: Res<()> = (|| {
        let n = std::io::copy(&mut req.as_reader().take(limit + 1), &mut file)?;
        if n == 0 || n > limit {
            return Err("The take is empty or exceeds the 256 MiB recording limit.".into());
        }
        file.sync_all()?;
        fs::rename(&temp, &target)?;
        Ok(())
    })();
    if let Err(err) = save {
        let _ = fs::remove_file(temp);
        return Err(err);
    }
    Ok(json!({"path":target}))
}
// Stream large music sessions directly to the chosen project directory.
// Never recreate a disconnected volume or truncate an existing project.
fn save_arrangement(req: &mut Request, app: &App) -> Res<Value> {
    let dir = PathBuf::from(
        request_header(req, "X-Project")
            .and_then(decode_component)
            .ok_or("Select a project folder.")?,
    );
    let id = request_header(req, "X-Project-Id");
    if id.is_none() && dir == app.home.join("Projects").join("VoiceMap") {
        fs::create_dir_all(&dir)?;
    }
    check_project(&dir, id)?;
    let name = request_header(req, "X-Project-File")
        .and_then(decode_component)
        .ok_or("Missing project name.")?;
    let (stem, ext) = name.rsplit_once('.').ok_or("Missing file extension.")?;
    if stem.is_empty() || name.len() > 235 || name.starts_with('.')
        || name.contains(['/', '\\']) || name.chars().any(char::is_control)
        || (!matches!(ext, "wav" | "vmap") && name != "Lyrics.txt")
    {
        return Err("Invalid project filename.".into());
    }
    let length = req.body_length().ok_or("Missing file size.")? as u64;
    let mut reader = req.as_reader();
    let head = if ext == "txt" {
        // Read a bounded UTF-8 draft in full before creating its destination.
        if !(1..=48000).contains(&length) {
            return Err("Check the lyric draft length.".into());
        }
        let mut contents = vec![0; length as usize];
        reader.read_exact(&mut contents)?;
        let text = std::str::from_utf8(&contents)?;
        if text.trim().is_empty() || text.contains('\0') || text.chars().count() > 12000 {
            return Err("Enter a lyric draft of 1–12,000 characters.".into());
        }
        contents
    } else {
        let magic: &[u8] = if ext == "wav" { b"RIFF" } else { b"VMSTUDIO1\n" };
        let mut head = vec![0; magic.len()];
        reader.read_exact(&mut head)?;
        if head != magic || length <= magic.len() as u64 {
            return Err("Incomplete audio or project file.".into());
        }
        head
    };
    for i in 1..=9999 {
        let path = dir.join(if i == 1 { name.clone() } else { format!("{stem} ({i}).{ext}") });
        let mut file = match OpenOptions::new().create_new(true).write(true).mode(0o600).open(&path) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e.into()),
        };
        let write: Res<()> = (|| {
            file.write_all(&head)?;
            let n = std::io::copy(&mut (&mut reader).take(length - head.len() as u64), &mut file)?;
            if n + head.len() as u64 != length {
                return Err("The transfer stopped before the file was complete.".into());
            }
            file.sync_all()?;
            Ok(())
        })();
        if let Err(e) = write {
            let _ = fs::remove_file(&path);
            return Err(e);
        }
        return Ok(json!({"path":path}));
    }
    Err("Choose a different project name.".into())
}
fn handle(app: Arc<App>, mut req: Request) {
    let url = req.url().to_owned();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let host_ok = request_header(&req, "Host") == app.origin.strip_prefix("http://");
    let origin_ok = request_header(&req, "Origin").is_none_or(|o| o == app.origin);
    if !host_ok || !origin_ok {
        answer(req, 403, "text/plain", vec![]);
        return;
    }
    if req.method() == &Method::Get {
        let asset: Option<(&str, &[u8])> = match path {
            "/" => Some((
                "text/html; charset=utf-8",
                include_bytes!("../ui/index.html"),
            )),
            // Shared classic scripts execute in order in the same window.
            // Keep the entire startup path to one stylesheet and one script.
            "/app.js" => Some((
                "text/javascript; charset=utf-8",
                concat!(
                    include_str!("../ui/app.js"), "\n;\n",
                    include_str!("../ui/voice-tools.js"), "\n;\n",
                    include_str!("../ui/production.js"), "\n;\n",
                    include_str!("../ui/region-tools.js"), "\n;\n",
                    include_str!("../ui/market.js"), "\n;\n",
                    include_str!("../ui/lyrics.js"),
                ).as_bytes(),
            )),
            "/app.css" => Some((
                "text/css; charset=utf-8",
                concat!(
                    include_str!("../ui/app.css"), "\n",
                    include_str!("../web/arranger.css"),
                ).as_bytes(),
            )),
            "/turkish.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/turkish.js"),
            )),
            "/narrator-tools.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/narrator-tools.js"),
            )),
            "/transfer.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/transfer.js"),
            )),
            "/arranger.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/arranger.js"),
            )),
            "/channel-stems.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/channel-stems.js"),
            )),
            "/arranger-view.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/arranger-view.js"),
            )),
            "/arrangement.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/arrangement.js"),
            )),
            "/media.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/media.js"),
            )),
            "/aiff.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/aiff.js"),
            )),
            "/media-worker.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/media-worker.js"),
            )),
            "/edits.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/edits.js"),
            )),
            "/project.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/project.js"),
            )),
            "/words.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/words.js"),
            )),
            "/transport.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/transport.js"),
            )),
            "/timeline-zoom.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/timeline-zoom.js"),
            )),
            "/recorder.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/recorder.js"),
            )),
            "/regions.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/regions.js"),
            )),
            "/region-panel.js" => Some((
                "text/javascript; charset=utf-8",
                include_bytes!("../web/region-panel.js"),
            )),
            _ => None,
        };
        if let Some((mime, bytes)) = asset {
            answer(req, 200, mime, bytes);
            return;
        }
        if path == "/audio" {
            let mut token = "";
            let mut filename = "";
            for part in query.split('&') {
                if let Some((k, v)) = part.split_once('=') {
                    match k {
                        "key" => token = v,
                        "path" => filename = v,
                        _ => {}
                    }
                }
            }
            if token == app.token {
                if let Some(p) = decode_component(filename) {
                    serve_audio(req, &p);
                    return;
                }
            }
        }
    }
    if request_header(&req, "X-Voice-Map") != Some(&app.token) {
        answer(req, 403, "text/plain", vec![]);
        return;
    }
    if req.method() == &Method::Get && path == "/api/compute" {
        json_resp(req, compute_devices(&app.engine));
        return;
    }
    if req.method() == &Method::Get && path == "/api/status" {
        let snapshot = app.job.lock().unwrap().status(query);
        if let Some(value) = snapshot {
            json_resp(req, value);
        } else {
            answer(req, 404, "application/json",
                br#"{"error":"This job is no longer in recent activity."}"#.to_vec());
        }
        return;
    }
    if req.method() == &Method::Get && path == "/api/session" {
        let voices = match models(&app) {
            Ok(voices) => voices,
            Err(e) => {
                answer(
                    req,
                    400,
                    "application/json",
                    serde_json::to_vec(&json!({"error":e.to_string()})).unwrap(),
                );
                return;
            }
        };
        let saved = fs::read(app.home.join("session.json"))
            .ok()
            .and_then(|x| serde_json::from_slice::<Value>(&x).ok());
        json_resp(
            req,
            json!({"version":env!("CARGO_PKG_VERSION"),"platform":env::consts::OS,"arch":env::consts::ARCH,"home":app.home,
            "modelHome":app.model_home.as_ref().map(|root| &root.path),
            "project":app.home.join("Projects").join("VoiceMap"),"models":voices,"saved":saved}),
        );
        return;
    }
    if req.method() != &Method::Post {
        answer(req, 404, "text/plain", vec![]);
        return;
    }
    if path == "/api/microphone" || path == "/api/arrangement" {
        let response = if path == "/api/arrangement" {
            save_arrangement(&mut req, &app)
        } else {
            record(&mut req, &app, query.strip_prefix("ext=").unwrap_or(""))
        };
        match response {
            Ok(v) => json_resp(req, v),
            Err(e) => answer(
                req,
                400,
                "application/json",
                serde_json::to_vec(&json!({"error":e.to_string()})).unwrap(),
            ),
        }
        return;
    }
    let response: Res<Value> = (|| {
        let data = json_body(&mut req)?;
        match path {
            "/api/project" => choose_project(&data),
            "/api/job" => start(app.clone(), data),
            "/api/stop" => {
                let id = match data.get("id") {
                    Some(value) => Some(value.as_u64().ok_or("Invalid job ID.")?),
                    None => None,
                };
                stop(&app, id)?;
                Ok(json!({}))
            }
            "/api/pick" => Ok(json!({"paths":picker(data["kind"].as_str().unwrap_or("file"))?})),
            "/api/save" => {
                let tmp = app.home.join("session.tmp");
                let _guard = app.job.lock().unwrap();
                fs::write(&tmp, serde_json::to_vec(&data)?)?;
                fs::rename(tmp, app.home.join("session.json"))?;
                Ok(json!({}))
            }
            "/api/folder" => {
                let p = PathBuf::from(data["path"].as_str().unwrap_or("")).canonicalize()?;
                if !p.is_dir() {
                    return Err("Folder not found.".into());
                }
                open_target(p.to_str().ok_or("Invalid file path.")?)?;
                Ok(json!({}))
            }
            "/api/quit" => {
                if app.job.lock().unwrap().pid.is_some() {
                    return Err("Stop the active job before quitting.".into());
                }
                thread::spawn(|| {
                    thread::sleep(std::time::Duration::from_millis(300));
                    std::process::exit(0)
                });
                Ok(json!({}))
            }
            _ => Err("Unknown request.".into()),
        }
    })();
    match response {
        Ok(v) => json_resp(req, v),
        Err(e) => answer(
            req,
            400,
            "application/json",
            serde_json::to_vec(&json!({"error":e.to_string()})).unwrap(),
        ),
    }
}
fn main() -> Res<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() && cfg!(target_os = "linux") {
        let desktop = Path::new("/usr/lib/voice-map/desktop/electron");
        if desktop.is_file() {
            return Err(std::os::unix::process::CommandExt::exec(&mut Command::new(desktop)).into());
        }
    }
    match args.first().map(String::as_str){
        Some("--version")=>{println!("Voice Map {}",env!("CARGO_PKG_VERSION"));return Ok(());}
        Some("--mix") if args.len()>=3=>return audio::mix(Path::new(&args[1]),&args[2..].iter().map(PathBuf::from).collect::<Vec<_>>()).map_err(|e|e.to_string().into()),
        Some("--voice-blend") if args.len()==6 => return audio::blend(Path::new(&args[1]),Path::new(&args[2]),args[3].parse()?,args[4].parse()?,Path::new(&args[5])).map_err(|e|e.to_string().into()),
        Some("--collect") if args.len()==3=>return audio::collect(Path::new(&args[1]),Path::new(&args[2])).map_err(|e|e.to_string().into()),
        None|Some("--headless")=>{},
        _=>return Err("voice-map [--headless | --version | --mix OUT.wav TRACK... | --collect SOURCE.wav DIR]".into())
    }
    let home = local_data();
    let model_home = match env::var_os("VM_MODEL_HOME") {
        Some(value) => {
            let path = PathBuf::from(value);
            let identity = ModelHome::identity(&path)?;
            Some(ModelHome { path, identity })
        }
        None => None,
    };
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(&home)?;
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(home.join("studio.lock"))?;
    if unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
        let previous = fs::read_to_string(home.join("studio.url"))?;
        if previous.starts_with("http://127.0.0.1:") {
            if args.is_empty() {
                open_target(previous.trim())?;
            } else {
                println!("{}", previous.trim());
            }
            return Ok(());
        }
        return Err("Voice Map is already open.".into());
    }
    let server = Server::http("127.0.0.1:0")?;
    let addr = server
        .server_addr()
        .to_ip()
        .ok_or("The local server has no TCP address.")?;
    let mut bytes = [0u8; 24];
    File::open("/dev/urandom")?.read_exact(&mut bytes)?;
    let token = bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    let origin = format!("http://{addr}");
    let url = format!("{origin}/#{token}");
    let file = home.join("studio.url");
    fs::write(&file, &url)?;
    fs::set_permissions(file, fs::Permissions::from_mode(0o600))?;
    let app = Arc::new(App {
        home,
        model_home,
        origin,
        engine: engine_path()?,
        token,
        job: Mutex::new(Job {
            id: 0,
            owner: "production",
            previous: VecDeque::new(),
            action: String::new(),
            phase: "idle".into(),
            pid: None,
            logs: VecDeque::new(),
            result: Value::Null,
        }),
    });
    println!("{url}");
    if args.is_empty() {
        let _ = open_target(&url);
    }
    for req in server.incoming_requests() {
        let a = app.clone();
        thread::spawn(move || handle(a, req));
    }
    Ok(())
}

#[test]
fn parallel_loopback_requests_release_idle_connections() {
    use std::net::TcpStream;
    use std::time::{Duration, Instant};

    let server = Server::http("127.0.0.1:0").unwrap();
    let addr = server.server_addr().to_ip().unwrap();
    let timeout = Duration::from_secs(8);
    let deadline = Instant::now() + timeout;
    // Open more sockets than the minimum reader pool before sending the
    // first reply. Behave like a browser and honor the server's close flag.
    let mut clients = Vec::new();
    for i in 0..16 {
        let mut stream = TcpStream::connect_timeout(&addr, timeout).unwrap();
        stream.set_read_timeout(Some(timeout)).unwrap();
        stream.set_write_timeout(Some(timeout)).unwrap();
        let request = if i % 2 == 0 {
            "GET /app.js"
        } else {
            "POST /api/save"
        };
        write!(
            stream,
            "{request} HTTP/1.1\r\nHost: {addr}\r\nConnection: keep-alive\r\nContent-Length: 0\r\n\r\n"
        ).unwrap();
        clients.push(thread::spawn(move || {
            let mut reader = BufReader::new(stream);
            let mut header = String::new();
            while !header.ends_with("\r\n\r\n") {
                assert_ne!(reader.read_line(&mut header).unwrap(), 0);
            }
            assert!(header.starts_with("HTTP/1.1 200 OK\r\n"));
            assert!(header.contains("\r\nConnection: close\r\n"));
            assert!(header.contains("\r\nContent-Length: 2\r\n"));
            assert!(header.contains("script-src 'self'"));
            let mut body = [0; 2];
            reader.read_exact(&mut body).unwrap();
            assert_eq!(&body, b"ok");
        }));
    }
    for _ in 0..clients.len() {
        let req = server
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
            .unwrap()
            .expect("Loopback request stalled behind idle keep-alives");
        answer(req, 200, "text/plain", b"ok");
    }
    for client in clients {
        client.join().unwrap();
    }
}
