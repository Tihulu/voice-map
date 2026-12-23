# Voice Map

Voice Map is a local voice and music production studio for Debian/Ubuntu/Pop!_OS on x86-64 and Apple Silicon Macs on macOS 14 or newer. The Rust desktop launcher opens a private studio in the system browser. Models are downloaded when a workflow first needs them. Audio processing, training, synthesis and export run on the computer. No subscription or API key is required for the standard workflows.

## Install

Run this line on Debian, Ubuntu, Pop!_OS or Apple Silicon macOS.

```sh
curl -fsSL https://raw.githubusercontent.com/Tihulu/voice-map/v0.2.0/install.sh | sh
```

[Release and checksums](https://github.com/Tihulu/voice-map/releases/tag/v0.2.0) · [Debian amd64 package](https://github.com/Tihulu/voice-map/releases/download/v0.2.0/voice-map_0.2.0_amd64.deb) · [Apple Silicon DMG](https://github.com/Tihulu/voice-map/releases/download/v0.2.0/Voice-Map-0.2.0-arm64.dmg)

Linux installs a **Voice Map** application entry and the `voice-map` command. The Mac installer places `Voice Map.app` in `~/Applications` and opens it. You can also drag the app from the DMG into Applications. The app is ad hoc signed. This release has no Apple Developer ID notarization. Python, model runtimes and voices are managed by the app. **Project folder** selects where audio and exports are written, including external drives.

## Choose a workflow

| Workspace | Input and controls | Local exports |
| --- | --- | --- |
| Conversation | One audio/video file, 2–8 speakers, optional solo reference times, independent RVC weight and pitch for each track | Aligned original speaker WAVs, converted 40 kHz WAVs, final mix |
| Audio repair | Optional background music removal with UVR MDX-Net, speech noise reduction with GTCRN, or full-bandwidth spectral cleanup for singing | Clean speech or polished vocals, plus separated stems when selected |
| Script narration | English, German or Turkish text, local Piper narrator, reading speed and optional RVC target | Narration WAV and optional converted voice |
| Vocal studio | A recording of a song. Export vocals/backing, replace the singer, or learn a voice from isolated singing | Vocal and accompaniment, cleaned vocal, converted lead and stereo remix, or an RVC weight |
| Music production | Style prompt, original lyrics or instrumental mode, language, tempo, key, meter, seed and duration. Add an instrument using source context, change a time range, restyle a recording, or master a mix | Stereo 48 kHz generation, separate new instrument and full mix, revised audio, or a two-pass loudness master |
| Audio to MIDI | Pitched performance or isolated vocal, onset threshold, minimum note duration and General MIDI program | Standard MIDI and a CSV note list with onset, offset, pitch and amplitude |
| Model library and voice training | Local `.pth` with optional `.index`, public Hugging Face model search, microphone takes, separate files or a speaker track | Installed voices and exported locally trained RVC weights and retrieval indexes |

### Four people in a two- or three-hour conversation

1. Open **Conversation**. Choose the recording, set **Speakers** to four, and select **Speaker turns** for ordinary turn-taking.
2. Select **Separate speakers**. Listen to the tracks. Open **Reference voices and sections to review**, select a passage and use **Play passage** to jump to that speaker at the right time. If voices are similar or someone speaks infrequently, enter a clean 1.5–15 second solo reference per person and run again. Reference order determines track order.
3. Open **Model library** to import or find RVC inference weights. In **Voice routing**, choose a different target for each speaker, or keep selected voices unchanged. Use **Render tracks and mix**. Drop the exported WAVs into your DAW at time zero.

Speaker-turn routing can include both voices during overlap. The optional **PixIT** mode separates simultaneous sources acoustically. Its local model handles up to three simultaneous voices in a window, and bleed is possible. Its first download requires accepting the two Hugging Face model conditions and entering a read token. Links appear in the studio. The token is not saved in project state.

### Replace a singer or create a voice weight

In **Vocal studio**, choose the song, then **Replace singer and rebuild the mix** or **Train an RVC voice from the isolated singer**. Both routes first separate the stereo backing and clean the lead. Replacement keeps the original backing, renders the new vocal, and exports both the vocal and the remix. For training, use recordings you have permission to use, and listen for backing vocals or residual instruments. Multiple clean takes of the same performer can be combined in **Voice training**. A short training run verifies the workflow. Natural-sounding results depend on the material and training settings.

**Model library** searches public Hugging Face cards and downloads revision-pinned compatible RVC `.pth` or `.zip` files. An `.index` belongs to its matching voice. Choose an exported RVC inference checkpoint. Model cards explain their individual usage terms. Voice Map reads metadata without executing downloaded pickle instructions and uses restricted weight loading at inference.

### Produce and edit music

**Generate a new song** accepts style, lyrics and musical settings. Leave lyrics empty for instrumental generation. Bracketed labels such as `[Verse]` and `[Chorus]` mark sections. Use a fixed seed to reproduce a take with the same backend. A different seed requests a different performance. Lyrics, style and timing guide a generative model and can vary in the result.

**Add an instrument track** uses the source recording as context and generates the chosen instrument with ACE-Step's base model. You receive the part alone and combined with the source. **Revise a time range** preserves the original 48 kHz working copy outside the selected interval, with a short crossfade inside the edges. **Restyle a recording** transfers the overall musical direction. Source edits support up to ten minutes per take. **Master a mix** measures loudness on the first pass, then exports a stereo master with compressor and true-peak limiting. Audio-to-MIDI works best on one pitched instrument. Percussion transcription, printed sheet music and exact recovery of every instrument in a dense master are outside that workflow.

## Local engines and acceleration

| Operation | Device selection |
| --- | --- |
| RVC training and conversion | NVIDIA CUDA 12.8 build on a compatible Linux driver, including RTX 50-series. Metal/MPS on Apple Silicon. CPU is available. If a Mac conversion stalls inside a native kernel, the supervisor retries on CPU and reuses finished blocks. |
| ACE-Step 1.5 song generation and editing | Bundled native GGML synthesizer uses Metal on Apple Silicon or Vulkan on compatible Linux GPUs, including NVIDIA. It can use CPU without an available GPU. Quantized 2B-parameter diffusion models are downloaded on demand. |
| MIDI transcription | The Basic Pitch Core ML model requests all compute units on Apple Silicon. Apple's scheduler chooses supported CPU, GPU and Neural Engine operators. On Linux an accessible OpenVINO NPU is compiled and tested first, followed by ONNX CUDA or CPU. A failed provider probe falls back. |
| Speaker turns, UVR vocal isolation, GTCRN, Piper and mastering | Local CPU inference, streaming FFmpeg and Rust DSP. PixIT uses CUDA when available and CPU on Mac. |

**Compute devices** reports the host hardware. **Activity** reports the backend used by each job. Hardware support is model-specific. Core ML does not guarantee every layer uses the Neural Engine. A GeForce RTX GPU uses its CUDA or Vulkan path. The app does not require the user to install a CUDA toolkit. The NVIDIA driver must support the relevant runtime.

The first music render downloads about 2.57 GB of weights. Songs with lyrics add a 710 MB local music language model that arranges a performance from the exact submitted text before audio synthesis. The first source-conditioned edit adds about 1.45 GB for a separate model. RVC has its own runtime and models. Long sessions need additional space for aligned WAVs and resumable blocks. Conversation processing uses 90-second windows, fixed cross-recording speaker references and compressed turn caches. Missing local speaker clusters are reconciled with voice embeddings and flagged for listening. RVC uses 12-second CUDA blocks and six-second CPU or Metal blocks, skips digital silence, retains the loaded model and caches each converted track separately.

Linux data defaults to `~/.local/share/voice-map`. macOS uses `~/Library/Application Support/Voice Map`. The studio listens on loopback with a per-session token. Model provisioning and catalog search are separate from recording processing. Linux seccomp and macOS sandbox profiles block external IP connections for audio workers and their child processes. Internet is required to fetch new models or search the catalog, and installed engines can run offline. The optional PixIT installation on Mac can need Command Line Tools for a dependency.

## Build and verification

Use Rust 1.91.1 or later. `cargo run --release` starts the studio. Build the native music helper with `packaging/build-music.sh metal`, `vulkan` or `cpu`; source runs can set `VM_MUSIC_BIN` to the resulting `target/native-music/ace-synth`. `packaging/build-linux.sh` creates a `.deb`, and `packaging/build-mac.sh` creates and verifies a native DMG. The helper is built from pinned ACE-Step C++ and GGML revisions; licenses are included in both packages.

The release workflow exercises the installed app, local microphone capture in Chromium, source separation, partial speaker recovery, RVC training and conversion, then runs the published one-line installer on Debian and Apple Silicon. Production tests cover actual local narration, noise reduction, basic-pitch note output and stereo generation. Physical RTX 5080/M4 throughput and third-party voice-model quality vary with the hardware and material.

[Applio/RVC](https://github.com/IAHispano/Applio) · [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx) · [PixIT](https://huggingface.co/pyannote/speech-separation-ami-1.0) · [Piper voices](https://huggingface.co/rhasspy/piper-voices) · [Basic Pitch](https://github.com/spotify/basic-pitch) · [ACE-Step 1.5 native engine](https://github.com/ServeurpersoCom/acestep.cpp) · [Quantized music weights](https://huggingface.co/Serveurperso/ACE-Step-1.5-GGUF)
