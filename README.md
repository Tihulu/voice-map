# Voice Map Studio

Voice Map is a local multitrack audio studio. **[Open Web Studio](https://tihulu.github.io/voice-map/)** to separate overlapping voices, clean up recordings and edit tracks directly in your browser.

Choose **Web Studio** for the browser and home screen, **Portable** for a desktop mixer, or the **full desktop edition** for the Rust production engine. Your recordings, voice references and renders stay on your device. Models download on demand.

[Install](#install) · [Compare features](#choose-an-edition) · [Replace a singer](#change-the-voice-in-an-existing-song) · [Separate a channel](#separate-a-channel) · [External drives](#save-to-an-external-drive) · [Hex Helper](#transcript-and-hex-helper) · [Türkçe](#türkçe)

## Install

### Audio fixes in 0.7.19

Open the **original recording** and run separation again. Old WAVs and saved project tracks keep their existing audio. The desktop engine creates new caches for speaker turns and converted voices.

- **Short replies or overlapping voices**. Choose **Speakers → Group conversation** with **Scan for missed overlap** enabled. For continuous overlap on one mic choose **Overlapping voices** and the best known count. **Speaker turns** assigns a shared sample to one lane with a brief handoff. It cannot unravel simultaneous voices by itself.
- **Vocal mixed with instruments**. Start with **Detailed · wide** and compare **Strong · two passes** on a difficult excerpt. When all model estimates are zero, the mixer keeps unclassified sound in **Other** or the backing. It links the left and right estimates when the source spectra closely match.
- **Pitch jumps or metallic .pth output**. Choose the full edition and a pitch-guided model. Use **Speech** for speech and **Singing** for a song. The presets preserve the speaker ID. Every tracker now uses one pitch timeline for the take. RVC checks short jumps against the waveform, keeps voiced excitation within 50–1100 Hz and aligns periodic overlaps when the signals agree. Very large shifts may reach these limits. If the timbre still warbles, compare the same passage with **Feature index influence** set to zero. Use the matching index for the selected weight.

### Web Studio and mobile

Open [Web Studio](https://tihulu.github.io/voice-map/) over HTTPS. **Studio guide → Install Web Studio** explains installation. On iPhone and iPad, use Safari → Share → Add to Home Screen. On Android, use Chrome → Install app or Add to Home screen. On a computer, use the browser's install option when available.

The editor can reopen offline after its first successful cache setup. Use AI tools online once to load their runtime files and models. Available memory and browser storage vary. Save a `.vmap` before closing the app or switching devices. Open that file on the second device to continue. Model files and external folder permissions stay on the original device.

### Voice Map Portable

Find **Voice-Map-Portable** in the [release assets](https://github.com/Tihulu/voice-map/releases). Test builds are separate from releases. Compare the file's SHA-256 with the published SHA256SUMS before extracting it.

| System | Archive ending | After extracting the entire archive |
| --- | --- | --- |
| Windows x64 or ARM64 | `windows-x64.zip` or `windows-arm64.zip` | Open `Voice Map Portable.exe` in its folder. Keep its supporting files together. |
| macOS 14+ Intel or Apple Silicon | `macos-x64.zip` or `macos-arm64.zip` | Open `Voice Map Portable.app`. The app is ad hoc signed and has no Apple notarization. |
| Desktop Linux x64 or ARM64 | `linux-x64.tar.gz` or `linux-arm64.tar.gz` | Run `./voice-map-portable` from the extracted directory. The system needs Electron's desktop libraries and Chromium sandbox support. |

Windows builds have no Voice Map publisher signature. Portable keeps local app settings in its own user profile. Select external drives under **Engine settings → Storage**. Its **Music production** arranger runs inside the mixer. For **Song cover**, choose or record a voice reference. **Transcript** uses local Whisper Tiny. Portable has no production server or pairing code. Advanced desktop instructions below refer to the full edition.

### Full desktop edition

Run this line on Debian, Ubuntu, Pop!_OS or Apple Silicon macOS. If the next version is still building, the installer selects the latest published package and prints its version.

```sh
curl -fsSL https://raw.githubusercontent.com/Tihulu/voice-map/main/install.sh | sh
```

**Update on Apple Silicon and remove older copies.** Save your work and quit Voice Map with Command-Q. Run this command in Terminal.

```sh
curl -fsSL https://raw.githubusercontent.com/Tihulu/voice-map/main/install.sh | sh -s -- --remove-old
```

The installer verifies the download and app signature, updates `~/Applications/Voice Map.app` and opens it. It then moves older Voice Map copies from `/Applications` and `~/Applications` to the Trash. It checks the bundle ID and version, skips links, preserves newer builds and leaves your projects, models and preferences in place. If macOS prevents moving a shared copy, the installer prints its path.

[Download the latest Apple Silicon DMG, Debian amd64 package or SHA256SUMS](https://github.com/Tihulu/voice-map/releases/latest)

Linux installs a **Voice Map** application entry and the `voice-map` command. The Mac installer places `Voice Map.app` in `~/Applications` and opens it. You can also drag the app from the DMG into Applications. The app is ad hoc signed. This release has no Apple Developer ID notarization. Python, model runtimes and voices are managed by the app. Use **Project folder** for Production Studio results and **Engine settings → Storage → Projects and exports** for [mixer exports](#save-to-an-external-drive).

## Mix several tracks at once

Starting in **0.7.15**, use the checkboxes in **Arrangement** or **Mixer**. Ctrl-click or Cmd-click a name to add or remove a track. Shift-click selects a range. **Select all** and **Clear** also work on touchscreens.

- Use **Mute**, **Solo** and **±1 dB** to audition a group. If one fader reaches its limit, the group stops there to preserve the balance.
- Choose **To Production** to copy just those channels. **Duplicate** and **Remove** work on the whole selection. Undo reverses a batch in one step.
- **Bounce to track** creates one stereo track and mutes the originals. **Export WAV** in the selection bar saves the same combination with the full session length. Both include every checked track, even muted ones, and retain its timing, gain and pan. **Export mix** uses the session's mute and solo settings.

**Master** controls listening volume from 0 to 100%. Click the speaker to mute playback and click the percentage to reset. The setting is remembered locally. Lowering Master leaves recordings, project levels, voice references and exported files unchanged.

## Change the voice in an existing song

**Using a .pth voice in 0.7.19**

1. For a full mix, open **Replace singer → Installed weight · RVC** and choose a pitch-guided voice. This isolates vocals before conversion. For a clean vocal, use **Voice map → Solo voice**. Use the desktop app or connect the web editor to the updated desktop engine.
2. Click **Singing** to reset previous tuning, register and formant edits while keeping the chosen voice and speaker ID. To keep custom settings, change only **RVC settings → Pitch tracker → Singing · follow source**. This tracker is the default for new full-song RVC conversions and **Vocal studio → Replace singer**. Explicit tracker choices are retained.
3. On a full song, select a passage with a pitch jump, click **Preview 6 s** and switch between **Original** and **New vocal**. Start with transpose and cents at 0, expression at 1×, register at 0, correction off and no median smoothing. Check difficult passages again in the complete take if you change register or expression. A preview measures only the selected excerpt.

Singing cross-checks the RMVPE pitch estimate against Praat and the vocal waveform. The default RMVPE tracker also uses this input check when Praat is installed. Older offline runtimes without Praat can still use RMVPE. It follows the original tuning, including slides and vibrato. Overlapping blocks read the same pitch timeline and use one register for the take. Singing also checks the converted voice. For sustained drift it tries a local pitch adjustment and keeps only passages where the measured pitch moves closer to the guide. It skips uncertain frames. If the weight has no F0 guidance, use a pitch-guided weight for melody control. Backing voices, bleed and the range covered in training can still affect the result.

For a quick cover, open **Song cover** in the sidebar. Choose the song and a clear sample of a voice you have permission to use, or select **Record a voice** and review the recording. Click **Make cover**. Switch between **Full song** and **New vocal**, then save either WAV. Changing the voice can reuse the backing. **Clear** discards the temporary files from this tool. Your open project stays as it was.

| What you have | Where to start | Result |
| --- | --- | --- |
| A finished mix and an installed RVC voice | [Desktop Vocal studio](#replace-a-singer-or-create-a-voice-weight) | Separate the vocals, change the voice and remix the song in one job. |
| A finished mix and a short reference recording | [Web or desktop editor](#use-a-reference-recording) | Choose **Quick start → Replace singer** to save a stereo WAV or edit two tracks. |
| An isolated vocal | **Voice map → Choose reference recording** | Map the vocal directly. Skip separation. |

Use recordings and voices you own or have permission to use. Backing singers can end up on the same vocal track as the lead. Listen for changes to harmonies or traces of the old vocal before exporting.

## AI Market

Open **AI Market** in the sidebar. Type a task, language or model to filter the local catalog. **Search Hugging Face** in the main editor and **Search online** in Production send the search term to Hugging Face. Audio, lyrics and project files stay on your computer. Compatible catalog downloads use fixed sources and checksums. Unverified community results are marked **View only**. Review the source and license before choosing a model. RVC results can be inspected separately in the model library.

- In the main editor choose **Install → Use** for transcription, speaker and stem separation, voice mapping, repair and narration. Browser and native model stores use different file formats. Check **Model storage** before downloading.
- For song generation, editing and writing lyrics, choose **Desktop AI Market** or open **AI Market** inside Production Studio. The desktop catalog also includes multilingual Piper voices, speech repair and separation. **Install** shows the missing download size including shared components. Choose **Use model** once installed. Check or cancel work in **Activity**.
- Under **New songs**, try **ACE-Step 1.5 · SFT · Q8_0** for a 50-step render. Allow about 3.67 GB if the encoder and decoder are also missing. The default **Turbo · Q4_K_M** uses eight steps. Higher precision and more steps require more resources and do not guarantee a better result. **Editing** selects a Base model for AI Fill and individual instruments. **Lyrics** selects the local language model. Selections persist between sessions. **Restore defaults** switches back to the bundled settings.

## Music production

Open **Music production** in the sidebar. In the full desktop edition it opens the Production Studio window. Portable and the unpaired web app have a local audio editor with **Copy editor tracks** to start from a copy of your current mix. In the desktop app you can open a saved mixer project in Production with **Open**.

1. Drop one or more files, use **Add audio**, or record a microphone take at the playhead. Each file has its own channel. Use **M** to mute and **S** to solo a channel. Double-click a volume or pan slider to reset it.
2. Click the ruler to seek. Drag across the ruler and enable **Loop** to audition a passage. Press **Space** to play or pause and **Home** to return to the start.
3. Drag a clip to move it, or drag an edge to trim it. **Split** cuts the selected clip at the playhead. **Duplicate** adds a copy at the end of that channel. Set **BPM** and **Meter** for the grid and choose **Snap** to align edits. Grid settings leave playback speed and pitch unchanged.
4. **Save** writes a portable `.vmap` with the full source recordings, including audio outside trimmed regions. Reopen it in Music production to keep editable clips, channel grouping, tempo and meter. The main editor shows one track per clip. If you only want to share what you hear, **Export WAV** writes the full mix as 24-bit stereo at 44.1 kHz, respecting mute, solo, gain and pan.
5. On desktop, select **Project folder** for project saves and mixes. New files get a suffix if the name is taken. Open **Production tools** to work on additional takes or master a mix. **Add to arrangement** brings an exported WAV into the session without replacing existing tracks. Save before closing the window.

### Rearrange a song and keep the lyrics

1. In **Music production**, drag across the ruler and open **Sections**. Choose a part such as Verse or Chorus, then **Add section**. Without a range the first section covers the whole timeline. Adjust the start and end in seconds.
2. Type or paste lyrics or notes. Add more parts, use **Repeat** for a second chorus and move sections with the arrows. **Copy lyrics** copies the text with section headings.
3. Switch between **Original** and **Preview order** to hear the difference. **Keep sections** stores the list without moving clips. **Apply order** replaces the timeline with the listed ranges across all tracks, preserving their relative timing. Unlisted passages drop out. Use **Undo** to restore the previous arrangement.
4. Save and reopen the `.vmap` in **Music production** to retain the section names, lyrics, times and audio. Each project supports up to 64 sections and 256 clips. Lyrics are project notes and may be included in the saved file. This editor rearranges existing recordings.

### Keeping loud takes clean

New desktop takes pass through a 32-bit floating-point intermediate. Before writing the stereo 24-bit WAV, Voice Map measures true peak and integrated loudness. It lowers both channels together when needed, aiming for at most −2 dBTP and about −16 LUFS. It leaves quiet takes alone. When adding takes to Music production, the editor also measures the audible layers together and leaves at least 3 dB of sample headroom in each incoming group.

During playback, a stereo limiter catches peaks from overlapping groups in browsers with AudioWorklet support. The meters show the level before that limiter. If they turn red, select the loud tracks and reduce their gain together. If an old file crackles even when played quietly on its own, render a fresh take. Lowering the volume cannot restore peaks already clipped in a file.

### Copy channels between editors

Open a channel menu with its name or **⋯**. Choose **Copy to Production** or **Copy all to Production**. In the other direction, choose **Copy to editor** or **Copy all to editor**. Copies append to the current session, including muted channels. Start time, channel name, gain, pan, mute and solo travel with each track. **Undo** in the destination removes a batch. For a Production channel with multiple clips, the main editor receives one waveform that includes the gaps. Save a Production project to preserve each editable region.

These commands work between the two desktop windows or between the two editors in the same web tab. In a paired browser they use the in-tab editor for copies. For transfers across devices or into a separate paired tab, use a saved project.

### Write lyrics with AI

In **Music production → Production tools → Generate a new song**, open **Write lyrics with AI** below the lyrics box. Enter a topic, choose a language such as **Türkçe** and select **Generate lyrics**. The first request downloads the selected planner if needed. The default planner is about 710 MB. Writing text runs separately from rendering audio.

Edit the suggestion, then choose **Use lyrics** or **Append**. Applying it sets **Song language** too. Check names and phrasing before rendering. To try another version, use **Generate another draft**. Earlier suggestions remain available through **Activity → Review lyrics** while the session is open.

### Generated takes

On desktop, **Music production → Production tools → Render music** adds each finished take to the open arrangement at time zero. Only the first take in a batch starts unmuted. Use **M** or **S** to compare alternatives. **Undo** removes the batch in one step and leaves its exported files on disk.

Use **Channels after rendering** to choose what lands in the arrangement.

| Choice | Result |
| --- | --- |
| Stereo mix | One WAV track per take |
| Selected instrument tracks | A muted guide plus one track per selected part. Choose from lead vocals, backing vocals, drums, bass, guitar, keyboard, percussion, strings, synth, brass, woodwinds and FX. |
| Split mix | The completed take separated into vocals and backing, or vocals, drums, bass and other instruments in Electron. The reference mix is muted. |

With **Selected instrument tracks**, **Isolate from this mix** is the default. Each requested part comes from the same finished recording. Pick sounds present in the song. **New performance using this mix** keeps the alternate workflow for a new part based on the guide. Neither method guarantees perfect isolation. The editor checks several points across the decoded channels and warns before importing near-identical parts together. This can miss shifted copies or bleed, and a single-instrument song can match its own stem.

Click the headphones on a channel to hear only that part. Click a different pair to switch at the current position. This leaves mute, solo and exports unchanged. In **Latest takes**, **Split vocals + backing** and the Electron app’s **Split into 4 stems** work on an existing mix without making a new song. Use **Separation quality** to try another setting on the same take. The new split keeps your earlier tracks and mutes them. Undo restores the previous layout.

An added instrument gets its own track with the chosen layer gain. Extending a take adds the full extension once. The additional mix or tail is still available in **Latest takes**. **AI Fill** keeps its preview and apply step. If you open a different project while rendering, the previous job cannot add tracks to your new session. Check **Activity** for the files.

### Separate a channel

Click a track name or **⋯** and choose **Separate stems** in the main editor, Mixer or Music production.

- **Vocals + instrumental** gives two tracks aligned with the source. In Music production click either part to leave just the other one selected.
- Choose **Four stems** in Music production or **Custom** in the main editor. Select any combination of **Vocals**, **Drums**, **Bass** and **Other**. Other includes the remaining instruments together. Then click **Create tracks** with the displayed track count.
- For an entire track the original is muted for comparison. Stems retain its timing, volume, pan, mute and solo settings. **Undo** restores the original channel and removes the new tracks. In the main editor you can also limit processing to a selected range.

**Choosing separation quality in 0.7.19**

Start with a short passage where a quiet vocal overlaps a drum hit or guitar. In **Separate stems → Vocals + instrumental**, compare both tracks on their own before processing the entire recording. **Replace singer** and **Song cover** have the same quality options.

| Separation quality | When to use it |
| --- | --- |
| **Detailed · wide** (default) | Start here. The wide model separates more of the high frequencies and blends overlapping windows to smooth transitions. |
| **Strong · two passes** | Try this if the vocal still contains drums or the backing still contains vocals. It combines two estimates at different time offsets. Check soft consonants, backing voices and reverb tails as these may fade too. |
| **Fast · standard** | Use the original model pack for a quicker pass or when memory is limited. |

Detailed and Strong share one **Spleeter Wide** pack. **Spleeter Fast** is separate. Each pack takes about 79 MB on first use. Both work locally. The previous pack remains usable after upgrading.

For a second option on desktop, open **All workflows → Vocal studio**. **Detailed** runs UVR twice with opposite input polarities, then combines the results while keeping the vocal and backing aligned. **Fast** runs UVR once. In **Selected instrument tracks → Isolate from this mix**, choosing **Vocals** without **Backing vocals** also uses two-pass UVR. It groups singing voices together. Select both parts to request separate lead and backing tracks with the per-instrument model. Expect some overlap in dense mixes.

Separation uses the chosen channel, including trims and gaps between clips. Other tracks stay out of the input. Editing that channel’s audio before separation finishes invalidates the result. The desktop app uses the main mixer’s model folder and job queue. Keep that window open during separation. In the standalone native server without Electron, the local UVR tool provides vocal and instrumental isolation. The four groups are available in the packaged app and Web Studio.

### Channel controls

Click a track name or **⋯**, or right-click its header in the main editor, Mixer or Production Studio. **Move up** and **Move down** change the order without changing the audio timing. **Duplicate track** copies the channel and all its clips. You can rename, mix and edit the copy separately. **Remove track** takes the channel out of the session and leaves the original audio file on disk. Use **Undo** to bring it back.

Choose **Export aligned WAV** in the main editor or **Export track WAV** in Production Studio. Both write a 24-bit stereo WAV from zero to the end of the project, including gaps and the track’s volume and pan. Other channels, including soloed channels, are excluded. You can export a muted take without unmuting it. Import channel WAVs at time zero in your DAW. For the original recording without mixer settings or silence padding, use the main editor’s channel **WAV** button.

### Fill a region

Select a channel, then drag across the ruler. You can also press **R** to draw directly on the track, or hold **Shift** and drag. For a whole clip, click it without dragging. Press **F** to open the region panel. **Snap** follows the time signature and tempo of the arrangement.

- **AI Fill** in the desktop Production Studio uses the existing local edit engine. Describe the change, check the key and request one to four takes. It uses the chosen track before the mix controls, with nearby context. A gap needs nearby audio on that channel. Select up to ten minutes. The first use downloads model weights. Allow space in **Project folder** for the reference WAV and rendered takes. Use **Activity** to follow or cancel the job.
- **Loop clip** repeats any clip in your session to fill the selection, trimming the last repetition to fit. **Import take** places a file at the start of the region. A shorter file leaves the rest of the selection empty. Both options also work in the standalone web editor. For AI editing, transfer a saved project to the desktop app or connect the local engine before opening Music production.
- Compare **Original** with **Preview** in the mix. **Apply to region** replaces only the selected interval on the target channel. **Undo** restores the previous clips. If you move or trim the source while a take is rendering, the old result cannot overwrite the edit. Choose **Use current selection** to start a new fill.

## Zoom in the editor

In either editor, point at a waveform or the time ruler and spread two fingers on the trackpad to zoom in. Pinch to zoom out. The time under the pointer stays in place until you reach the edge of the recording. On a touchscreen use two fingers directly on the waveform. With a mouse, hold **Ctrl** and scroll. Regular scrolling still moves through the session.

Zoom runs continuously from **Fit** to **2048×**. Choose **Fit** from the zoom menu to see the whole session, or select a passage and click **Zoom into selection**. You can zoom during playback and background jobs without changing your selection.

## Work while audio is processing

The mixer can run two independent audio jobs at once. For example, start **Speakers** on one recording, select another track and start **Studio Voice**. You can still listen, seek, adjust the mix, record or import audio. Long waveform scans, selection processing and mix exports run in background workers.

A queued edit that encounters changed audio releases its slot safely. Other jobs keep running within the two-job limit, and only one mixer job can use the RVC engine at a time.

- Open **Jobs** above the timeline to see progress and recent results. Use **Cancel** for an individual job. Supported processes also have **Pause** and **Resume**. A paused job keeps its processing slot.
- Jobs remember the track, selected passage and settings you chose. Edits to the same track wait in order. If a previous operation changed the source audio, submit the next edit again on the new version. Finish or cancel the affected jobs before moving or deleting their track.
- **Save** and **Export mix** capture the session as it is when you click. Renders that finish later are new edits. Save again to include them. Opening a different project and changing the model folder require an idle queue.
- Desktop **Production** runs one native model job at a time. You can submit more work, change tools, audition previous results and check **Activity** while the engine is busy. The mixer can work alongside Production. Waiting jobs stay in memory, so keep the relevant window open.

## Studio Voice

Select a speech track and open **Studio Voice**. Pick **Natural**, **Bright**, **Full** or **Warm**, then use **Preview 6 s** to compare the original and processed sound at the playhead. **Studio mix** blends the two. Open **Tone and dynamics** to adjust room reduction, sibilance, leveling, warmth, clarity, compression, low cut, gate and output gain.

**Enhance voice** creates a new track and mutes the original. Select a passage to work in place, or choose **Enhance all** on separated speakers to process the group together. Undo restores the previous version. For overlapping voices, separate the speakers first and listen for bleed.

This is local processing for recordings. It uses GTCRN noise reduction and adaptive filters, independent of NVIDIA hardware or software. Set **Noise reduction** to zero for a model-free pass. Heavy echo, clipping and microphone distortion may remain. Start with Natural and reduce the mix if the result sounds too processed.

## Save to an external drive

In the mixer, open **Engine settings → Storage**. You can set either folder independently, including on an external SSD or USB drive.

- **Projects and exports → Choose folder** sends future project saves and mixer exports there. Open existing projects with **Open**. Duplicate names get a suffix. The separate Production workspace retains its own **Project folder** setting.
- **Models → Choose folder** creates or reuses **Voice Map Models** inside the selected folder. On another machine choose the same parent folder. Studio weights are checked before use. Missing weights are copied from the verified internal cache if available, or downloaded on demand. **Copy cached models** copies the mixer's verified cache without deleting it. Keep the drive connected until operations finish.
- If a verified mixer model cannot be written to the selected folder, the current job can use it in memory. A later job may download it again. Explicit installations still require a successful save. A model that fails the checksum is rejected.
- In the desktop app the folder also holds imported and trained RVC voices and supported production model assets. Existing internal voice libraries and production caches stay in place. Switch back with **Use internal storage** to access them. Close Production and disconnect paired sessions before changing model folders. Installed runtimes, helper-specific files and Hex Helper's own models stay in their original locations.
- Browser folder selection requires a directory picker and permission to read and write files. Unsupported browsers keep downloads and browser storage. A paired browser uses its own folder permissions. If access lapses, reconnect the disk and grant access in Storage. The app reports an unavailable folder instead of silently saving elsewhere.

## Group conversations and background music

1. Open **Speakers → Group conversation**. Leave **Number of speakers** on **Auto detect** for one to eight people. If short replies, similar voices or noise lead to an incorrect estimate, select a count. The count guides the model and does not guarantee that many audible channels. For constant overlapping speech with no solo examples, choose the actual number manually. Auto needs distinct voices to learn a profile for each person. With too few clear examples it may estimate only two people.
2. Keep **Scan for missed overlap** enabled to test active windows for simultaneous speech even if the first pass marked them as one person. This adds processing time on long recordings. Disable it for a faster pass or use **Speaker turns** if people rarely interrupt each other. Select a difficult passage to audition it. Group mode finds turns and uses a two-source neural separator recursively on overlap, then matches identities with voice embeddings and neighboring windows. It can output up to four voices at once. Three- and four-way separation is **experimental**. Leakage and swaps are common. In a fully overlapping test mix, some separated voices matched the isolated references less closely than the original mix did. Review each track before editing, publishing or training.
3. For continuous overlap, use **Overlapping voices** and choose **2 voices**, **3 voices** or **4 voices**. This mode checks every audible window, even if nobody speaks alone. For long interviews without overlap use **Speaker turns**. **Stereo mics** copies isolated left and right microphones. Press Esc to clear a selection before rendering the whole recording.
4. To keep speech and reduce the backing track in one operation choose **Audio repair → Remove background music**. On a selection only that passage changes. A full-track render adds a voice track and mutes the original. Singing in the background may remain.

## Transcript and Hex Helper

Choose a track, then open **Transcript**, choose the spoken language and click **Transcribe track**. Drag on the waveform to transcribe a selection. The text is linked to the clip. Click any word or timestamp to seek, use **Find words** to search and turn off **Play when I click a word** to move the playhead silently while paused. **Follow** highlights the current word and advances through the pages. A portable project stores the transcript with the audio. Export plain text, clip-relative JSON or session-aligned SRT.

**Automatic** prefers a compatible [Hex Helper](https://github.com/Tihulu/Hex-Helper) installation when using the full desktop edition or a paired browser. Voice Map reuses its local whisper.cpp executable and installed multilingual model. It does not read the Hex Helper history database or use remote transcription accounts. If no compatible runtime is found, the editor can run multilingual Whisper Tiny on this device using WASM. The first download is about 44 MB. Use the engine selector to choose either explicitly. Long recordings are read in short overlapping blocks. Save after stopping to keep completed passages.

To transfer captions without pairing, select a timestamped session in Hex Helper’s **History**. Choose **Export → JSON** or **SRT** when available, then **Save copy**. Use the transcript export with timestamps. The editable document JSON contains a different kind of data. In Voice Map select the matching audio track and choose **Transcript → Import Hex JSON, SRT or VTT**. Click a word to check that the audio and caption times agree. Word positions from recognition are estimates. When only sentence times are present the editor distributes words across each cue. Check the timing before making precise edits.

**Network use.** Web Studio downloads its site assets and requested model weights. These downloads disclose ordinary connection information to the hosting providers. Imported audio and transcript text stay on this device. Optional pairing sends audio to Voice Map over loopback on the same computer. The browser does not need a transcription API key. Model downloads need internet access unless cached. Save your project locally before closing the tab.

## Separate up to four people speaking at once

1. **Import audio → Speakers**. Choose **Overlapping voices** and select how many people share the mic (2–4). Use **Stereo mics** when each person already has one side of a stereo recording. This keeps both channels at the recording’s sample rate. For larger groups choose **Group conversation**.
2. **Preview 6 s**. Pick a busy section and compare the original with each speaker from A through D. In two-voice mode, **Keep solo speech** restores more of the original sound when one voice dominates. Turn this down if the background gets too loud. Optional cleanup runs separately on each output. Press **Esc** to clear a selection before rendering the whole recording.
3. **Separate 2 voices**, **Separate 3 voices** or **Separate 4 voices**. The mixed source stays muted for comparison. Each track retains pauses and simultaneous words at their original timeline positions. The three- and four-voice modes may return fewer tracks if the model cannot distinguish enough voices. During longer renders, pause between processing windows or cancel without changing the source. Keep the tab or window open.
4. **Review the voices**. Select a channel, click **Solo selected** and loop a phrase. Drag a range on a waveform or type In and Out times in seconds. **Swap with** exchanges the selected passage between two channels if identities drift. Silence, fade, adjust gain, trim, zoom or export just that phrase. Undo restores both sides of a swap.
5. **Audio repair**. Start with **Speech** for neural background noise reduction. For wide-band music and singing try **Vocal** or **Gentle**. Use **Processed mix** to bring back detail. **Clean both channels** updates the pair together, with one undo step.
6. **Voice map** or **Auto tune**. Map to a reference voice you have permission to use, or select an installed RVC weight with the desktop engine. For an isolated vocal choose the key and scale, or start with Chromatic and Natural. Compare the preview before changing correction strength, retune time or the attack and release. **Apply to selection** keeps samples outside the selected interval intact. With no selection, a full single-channel render adds a track and mutes the previous version.

**What to expect.** Overlapping voices runs Conv-TasNet at 16 kHz. With two voices it processes four-second windows. With three or four voices it uses three-second windows and applies the two-source model again to separate additional voices. This is experimental. Waveform matching, speaker embeddings and smooth transitions help keep each person on the same track. The model was trained on English speech. Similar voices, reverberation, very short interjections, long pauses and music can cause bleed or swaps. A short preview may assign speakers in a different order than a full render. Check the result before training a voice. Auto tune works on one pitched source at a time.

## Choose an edition

Electron and [GitHub Pages](https://tihulu.github.io/voice-map/) run the same interface, mixer and project format. Use a current browser with WebAssembly. WebGPU is optional.

| Task | Web Studio, installed web app or Portable | Full desktop or a paired browser |
| --- | --- | --- |
| Record a microphone, drag or split clips, loop, undo, mix, export WAV, open and save .vmap projects | Yes | Yes |
| Separate a conversation | Auto count (1–8), up to four simultaneous voices experimentally, stereo mics or speaker turns | Also native long sessions, manual speaker references and optional PixIT |
| Separate vocals, drums, bass and other instruments | Automatic activity detection, single output, or multiple selected groups | Also dedicated vocal isolation and remixing |
| Correct pitch | Six scales, three presets, formant control and response settings | Same |
| Change a voice | Reference audio, source/target blend and short A/B preview | Also installed RVC weights, retrieval indexes, model search and local training |
| Transcribe speech | Local Whisper, timed words, Hex JSON import, SRT, WebVTT | Also compatible installed Hex Helper runtimes |
| Repair, extract notes and narrate | Neural speech cleanup, spectral denoising, high-pass, compression, single-melody MIDI and CSV, six English, German and Turkish narrators | Also Basic Pitch and dialogue with multiple roles |
| Music production | Multitrack arrangement, recording, mixing, project files and WAV export | Also local production tools in a separate window or tab |

**Connect the browser to the desktop engine.** On the same computer, open **Engine settings → Create pairing code** in the full desktop edition. In the web studio open **Engine settings**, paste the code and select **Connect local engine**. Allow local network access and pop-ups for the studio if prompted. Codes work once within two minutes. Keep Electron running. Access is limited to this session for up to eight hours. Reloading the browser drops the in-memory key. Disconnect from Electron to revoke access. Only pair your own browser on the official site. Close any open production tabs when finished.

**Edit a session.** Use the red record button for a take, or drop files into Arrangement. Use Select (R) to drag a range, I and O to mark its edges, Esc to clear it and Move (V) to reposition a clip. Click the ruler to seek and choose **Split at playhead** to create two independent clips. Switch to **Mixer** for live meters, faders, pan, mute and solo. Space toggles playback, Home rewinds, Ctrl/Cmd+Z undoes and Ctrl/Cmd+Shift+Z redoes. Save a portable project before closing the session.

## Use a reference recording

In [Web Studio](https://tihulu.github.io/voice-map/) and the desktop editor from **0.7.14**, you can replace the singer without training a model. Use recordings and voices you own or have permission to use.

1. Choose **Quick start → Replace singer** and open the song. For an existing channel, choose **Replace singer** under the timeline, **⋯ → Replace singer** or **Voice map → Full song**. The Music production shortcut copies the selected channel to the main editor, preserving clip gaps.
2. Under **Reference audio · OpenVoice**, choose a clear voice sample without music, use a session track or choose **Record reference**. For an installed **RVC** voice, use the desktop app or connect Web Studio to it. **Voice character** adjusts the target voice’s influence.
3. For a microphone reference choose **Start recording**. Speak or sing a short phrase in a quiet room. Recording stops when you click **Stop recording** or after 20 seconds. Listen to the take, then choose **Record again**, **Cancel** or **Use recording**. Accepting a reference keeps it out of the mixer. **Remove reference** clears it from the selected song.
4. Put the playhead near a sung line. Choose **Preview 6 s** and switch between **Original**, **New mix**, **New vocal** and **Backing** at the same playback position. Adjust **Vocal level** by up to 12 dB in either direction and use **Update preview** to hear the change in the mix.

### Full song preview

**Full song** processes the entire channel even when a time range is selected. Use **Solo voice** for an isolated performance or to process just a selection.

| Output | What happens |
| --- | --- |
| **Song only · stereo WAV → Save song WAV** | Saves only the new vocal and backing as a 44.1 kHz, 24-bit stereo file ending in `-new-singer.wav`. Other tracks, timeline offsets and mixer settings stay out of this file. The session is unchanged. |
| **New vocal only · WAV → Save vocal WAV** | Saves the converted voice as `-new-vocal.wav` at the voice engine’s sample rate and level, without the backing or the mix fader adjustment. |
| **Two editable tracks → Replace singer** | Mutes the source and adds the vocal and backing at its position with its pan and level, including the vocal adjustment within the fader limits. A session reference is muted by default. **Undo** restores the previous mix. |

**Trying another voice.** The app reuses the most recent separation for the same unedited audio, separation quality and processing device. It keeps one full song (up to 256 MiB for both stems) and one preview (up to 8 MiB) in memory. A different preview position triggers a fresh split. Larger files still render. The voice conversion runs again with the current settings. Choose **Separation cache → Clear separated audio** to discard the cached stems. Opening a project also clears them.

The first run downloads about 79 MB for separation and 34 MB for OpenVoice. To save the result on an SSD, [choose the mixer export folder](#save-to-an-external-drive). Saved **.vmap** projects include the reference recording. Share the finished WAV to keep the reference file private.

<details>
<summary>Manual steps for 0.7.12 or separate control over each stage</summary>

1. Choose **Import audio** and open the song. In its **⋯** menu, choose **Separate stems → Vocals + instrumental → Create 2 tracks**.
2. Select the new **Vocals** track. Open **Voice map → Reference audio · OpenVoice → Choose reference recording**. Pick a clear excerpt of the target voice without music. **Voice character** adjusts how strongly the reference affects the vocal.
3. Place the playhead on a sung line and choose **Preview 6 s**. Clear any time selection with **Esc** before choosing **Render mapped track** for the whole song.
4. Keep the new vocal and **Instrumental** audible. Check that the source mix, old vocal and any separate reference track are muted. **Export mix** includes every audible track in a 44.1 kHz, 24-bit stereo WAV. Choose **Save** for an editable `.vmap` project.

</details>

## Arrange, separate and map a performance

1. **Import audio** accepts one or several files. The arrangement shows their real waveforms. Play or seek on the timeline, then use the **Inspector** for the clip start, gain, stereo pan or pitch. **M** mutes a track and **S** solos it. The transposer preserves duration and offers vocal formant preservation, with steps of one cent.
2. Choose **Stem splitter**. Auto detection retains active groups. **Voice only** removes backing music. **Instrumental** combines the other groups into one backing track. **Custom** lets you toggle individual groups and keep them separate or mix them together. Spleeter estimates vocals, drums, bass and other instruments. Guitars and keyboards remain grouped in **Other**. Very quiet entrances can be missed in Auto mode. Use Custom to force a desired group.
3. Select the vocal, open **Voice map** and choose a reference recording or a second track. **Voice character** blends source and reference speaker embeddings in OpenVoice. At the source endpoint the rendered channel retains the original recording. The target endpoint uses the reference timbre while words, note timing and phrasing come from the performance. A clean, isolated voice makes a better reference than a full mix.
4. In Electron or a paired browser, choose **Installed weight · RVC** for a local inference checkpoint. Open **Model library** to import a matching weight and index or search the catalog, or **Train a voice** to learn a weight from examples. **Render RVC track** places the result at the source position. **All workflows → Conversation** separates a long group recording into speaker tracks before mapping. Return to the arrangement and choose **Speakers → Load speaker tracks** to bring all separated speakers and their individual weight assignments into the mixer at time zero.
5. **Export channel WAV** saves the selected render. **Export mix** writes a stereo 44.1 kHz, 24-bit WAV with mute, solo, positions, gain and pan applied. **Save** stores original audio, processed clips and controls in a portable `.vmap` that reopens on either platform. The project also embeds selected voice-reference audio for repeatable renders. Installed RVC weights are referenced by their library ID.

On first use, allow about 79 MB for stem separation, 34 MB for reference mapping, 47 MB for Overlapping voices, 0.54 MB for speech enhancement and 36 MB for Speaker turns and about 56 MB for Group conversation with overlap. Narrator files download individually. The studio verifies pinned models and caches them when storage is available. Open **Engine settings** to clear the browser model cache or force WASM. Compatible two-voice separation, voice conversion and stem operators can use WebGPU, with a WASM fallback. A detected adapter does not guarantee every operator runs on it.

**Long AIFF recordings.** Drop an uncompressed .aif, .aiff or .aifc file into Arrangement. The web and desktop editors read the file in small blocks at its original sample rate, including audio past the 2 GiB boundary. Keep the file available until you finish or save a portable project. Watch the waveform progress indicator, then click the ruler to seek. To work on one passage, select it before choosing Speakers or Audio repair. Choose **Export channel WAV** to convert the recording. Exporting a full recording requires space for the output.

AIFF supports mono and stereo signed PCM at 8, 16, 24 or 32 bits. AIFF-C includes uncompressed big- and little-endian PCM and 32/64-bit floating point. For compressed AIFF-C, export uncompressed AIFF or WAV first. PCM WAVs are also read in blocks. Other compressed formats may require a full decode. For long production jobs, use **All workflows → Conversation**. Browser memory, file size and storage limits vary. **Speakers → Speaker turns** groups turns in order of first appearance. During simultaneous speech it can put both voices on one track. Listen to the result before training or converting any voice.

## Advanced local workflows

| Workspace | Input and controls | Local exports |
| --- | --- | --- |
| Conversation | One audio/video file, 2–8 speakers, optional solo reference times, independent RVC weight, voice controls and short A/B preview for each track | Aligned original speaker WAVs, converted 40 kHz WAVs, final mix |
| Voice changer | Recording, target weight, model presets and sample comparison | Full converted WAV and time-aligned A/B excerpts |
| Audio repair | Optional background music removal with UVR MDX-Net, speech noise reduction with GTCRN, or full-bandwidth spectral cleanup for singing | Clean speech or polished vocals, plus separated stems when selected |
| Script narration | Single narrator or up to eight speaking roles, six English/German/Turkish narrators, individual pacing and RVC mapping | Narrated WAV, or a full dialogue mix, one aligned stem per role, SRT and CSV cues |
| Vocal studio | A recording of a song. Export vocals/backing, replace the singer, or learn a voice from isolated singing | Vocal and accompaniment, cleaned vocal, converted lead and stereo remix, or an RVC weight |
| Music production | Style prompt, original lyrics or instrumental mode, language, tempo, key, meter, seed, duration and up to four takes. Extend audio from a chosen point, add an instrument using source context, change a time range, restyle a recording, or master a mix | Stereo 48 kHz takes, full extension and separate continuation, separate new instrument and full mix, revised audio, or a two-pass loudness master |
| Audio to MIDI | Pitched performance or isolated vocal, onset threshold, minimum note duration and General MIDI program | Standard MIDI and a CSV note list with onset, offset, pitch and amplitude |
| Model library and voice training | Local `.pth` with optional `.index`, public Hugging Face model search, microphone takes, separate files or a speaker track | Installed voices and exported locally trained RVC weights and retrieval indexes |

### Four people in a two- or three-hour conversation

1. Open **Conversation**. Choose the recording, set **Speakers** to four, and select **Speaker turns** for ordinary turn-taking.
2. Select **Separate speakers**. Listen to the tracks. Open **Reference voices and sections to review**, select a passage and use **Play passage** to jump to that speaker at the right time. If voices are similar or someone speaks infrequently, enter a clean 1.5–15 second solo reference per person and run again. Reference order determines track order.
3. Open **Model library** to import or find RVC inference weights. In **Voice routing**, choose a different target for each speaker, or keep selected voices unchanged. Use **Render tracks and mix**. Drop the exported WAVs into your DAW at time zero.

Speaker-turn routing can include both voices during overlap. The optional **PixIT** mode separates simultaneous sources acoustically. Its local model handles up to three simultaneous voices in a window, and bleed is possible. Its first download requires accepting the two Hugging Face model conditions and entering a read token. Links appear in the studio. The token is not saved in project state.

### Tune and compare a voice

In the mixer, use **Voice map → Installed weight · RVC** and **Preview 6 s**. The excerpt starts at the selection or near the playhead. Rebuild it with **Update preview** after changing the settings. For longer comparisons, open **Voice changer**, choose a file and an installed RVC weight, then open **Voice controls**. In **Conversation**, the same controls apply separately to every routed speaker. They are also available for a narrator, a dialogue role or an isolated singer. **Speech preset** and **Singing preset** set starting values. **Save model preset** stores your current choices for that weight on this computer. Select **Use model preset** on another track to recall them.

| Control | What you hear |
| --- | --- |
| Voice character (source to weight) | Moves the output from the source recording toward the selected RVC weight. It scales both the converted share and the requested index influence. Timing, articulation and melodic shape originate in the source. |
| Pitch tracker, speaker ID and register | Choose Singing, RMVPE, FCPE, Praat (PM) or CREPE, select an embedded speaker in a multispeaker weight and optionally match a target register of 65–440 Hz. A register of 0 keeps the source pitch register. |
| Formant timbre and quefrency | Adjust the strength and frequency scale of the vocal envelope independently, from 0.5× to 2×. Both controls at 1× bypass formant processing. |
| Converted voice (0–100%) | Mix the original and the converted performance. At 0% you hear the original. |
| Pitch shift and fine tuning | Transpose by up to 24 semitones and fine-tune by −100 to +100 cents. |
| Pitch expression (0–2×) | Scale pitch movement around the voiced median. 1× retains the contour. |
| Median filter radius (0–7 frames) | Smooth short pitch jumps in 10 ms frames. Zero disables smoothing. |
| Index influence (0–100%) | Increase retrieval from the target voice’s companion `.index`. Available for indexed weights. |
| Consonant protection (0–100%) | Preserve more unvoiced detail, including breaths, *s* and *t* sounds, when using an active index. |
| Original dynamics (0–100%) | Follow more of the source performance’s loudness envelope. |
| Pitch correction (0–100%) | Move voiced notes toward the chromatic scale. Set to 0% to retain slides and microtonal inflections. |
| Output gain (−36 to +12 dB) | Adjust the track level with peak protection for positive boosts. |

Use **Render A/B preview** for a 1–15 second excerpt. A start of **−1** finds the first audible passage on a sparse track. Switch between **A · Original** and **B · Converted** at the same playback position. Changes to blend or gain reuse the converted audio. When satisfied, render the full recording or all conversation tracks.

### Turkish narration

Choose **Turkish · Cem**, **Turkish · Fahrettin** or **Turkish · Fettah** in Narration or Script narration. Select a name with its surrounding words and click **Preview narrator**. With no selection, the preview uses the opening sentence. Previews are limited to 240 characters. You can listen in the main editor without adding a track. In Production Studio, the preview saves a short WAV before output voice conversion. Compare **Original narration** with **Mapped narration** after rendering.

Try **Steady reading** for difficult names. It sets speed to 0.95×, voice variation to 0.5 and rhythm variation to 0.25. **Standard reading** restores those three controls to 1×, 0.667 and 0.8. The result depends on the voice and surrounding words. Both presets keep your script, dictionary and pauses.

Use the Turkish letters in the script. Turkish reading handles dotted and dotless I, common suffixes, times, percentages, numbers and abbreviations. For names or abbreviations, add one entry per line in **Turkish pronunciation**, such as `DAW = dav` or `Cagil = Çağıl`. A full form such as `Ahmet'i = ahmedi` takes precedence over a bare name. Straight and curly apostrophes match. Each Turkish speaker can have up to 100 entries within 4,000 characters. The original script stays in the editor and subtitles.

The first use downloads the selected voice. [Cem](https://huggingface.co/dcx514ai/piper-tr-turkish-tts-high/tree/3e5aedb158846c9fd8f1f0f11d160b800e90328f) uses a separate 24 kHz Piper model and a dedicated local desktop runtime. Model downloads use the configured model storage. Speech processing runs locally.

### Direct a dialogue

In **Script narration**, select **Multi-speaker dialogue**. Give each cast member a unique name, a narrator and an optional output weight. Under **Delivery and output voice**, set reading speed, pauses, timbre variation and rhythm variation independently. Enter one turn per line, for example `Alex: Are we ready?` followed on the next line by `Sam: Let's begin.` Render to export `dialogue.wav`, one aligned `cast_XX.wav` per speaking role, `dialogue.srt` and `cue-sheet.csv`. Import the WAVs at time zero. The cue sheet identifies which speaker owns each numbered track.

### Replace a singer or create a voice weight

**One-step desktop remix with RVC**

1. If your target voice is missing, choose **Voice library → Import a voice weight**. Pick an RVC inference `.pth` and its matching `.index` if available. Click **Add to library**.
2. Open **All workflows → Vocal studio**. Set **Project folder** to the destination for this job, including a writable folder on an external drive.
3. Choose **Replace singer and rebuild the mix**. Under **Source audio or video**, choose the complete song. Select the installed model under **Output voice** and click **Process vocal**. The app separates the backing, cleans the vocal, converts it and builds a new mix.

| File in the project results | Contents |
| --- | --- |
| `song-mix.wav` | Finished 48 kHz, 24-bit stereo song |
| `voice_1.wav` and `accompaniment.wav` | Converted vocal and original backing estimate for separate editing |
| `vocals.wav` and `polished-vocal.wav` | Isolated vocal before and after cleanup |

Use **Add to arrangement** on the mix or on the individual parts. Playing both together doubles the same material. If the voice sounds unchanged, check the selected model and keep **Voice character** and **Converted voice** above zero. Adjust **Production settings → Vocal gain (dB)** to rebalance the vocal against the backing.

**Train a voice** with **Train an RVC voice from the isolated singer** in Vocal studio, or combine clean recordings of the same performer in **Voice training**. Review the isolated vocal for backing voices and instrument bleed first. If you have only a short sample, follow the [reference recording workflow](#use-a-reference-recording).

**Model library** searches public Hugging Face cards and downloads revision-pinned compatible RVC `.pth` or `.zip` files. An `.index` belongs to its matching voice. Choose an exported RVC inference checkpoint. Model cards explain their individual usage terms. Voice Map reads metadata without executing downloaded pickle instructions and uses restricted weight loading at inference.

### Produce and edit music

In the desktop window, open **Music production → Production tools**.

**Generate a new song** accepts style, lyrics and musical settings. Leave lyrics empty for instrumental generation. Bracketed labels such as `[Verse]` and `[Chorus]` mark sections. Use a fixed seed to reproduce a take with the same backend. A different seed requests a different performance. Lyrics, style and timing guide a generative model and can vary in the result.

Set **Number of takes** to 1–4 to compare alternatives. A fixed starting seed produces a repeatable set of request parameters. Seed −1 picks a new starting point. Each take displays its actual seed. **Reuse settings and seed** recalls the render settings. **Extend this take** and **Restyle this take** use the selected audio as the source for a new job. For written lyrics, **Lyric arrangement variation** controls the local planner. Base-model edits expose style guidance. Restyling also exposes source influence.

**Extend a song** continues from the end or a chosen timestamp using up to the preceding 20 seconds as context. Choose 5–120 seconds of new audio per pass. `extended-song.wav` retains the 48 kHz source up to that point. `continuation.wav` contains the added section alone. Choosing an earlier timestamp starts a new ending. The source file stays available for another edit.

**Add an instrument track** uses the source recording as context and generates the chosen instrument with ACE-Step's base model. You receive the part alone and combined with the source. **Revise a time range** preserves the original 48 kHz working copy outside the selected interval, with a short crossfade inside the edges. **Restyle a recording** transfers the overall musical direction. Source edits support up to ten minutes per take. **Master a mix** measures loudness on the first pass, then exports a stereo master with compressor and true-peak limiting. Audio-to-MIDI works best on one pitched instrument. Percussion transcription, printed sheet music and exact recovery of every instrument in a dense master are outside that workflow.

## Local engines and acceleration

| Operation | Device selection |
| --- | --- |
| RVC training and conversion | NVIDIA CUDA 12.8 build on a compatible Linux driver, including RTX 50-series. Metal/MPS on Apple Silicon. CPU is available. If a Mac conversion stalls inside a native kernel, the supervisor retries on CPU and reuses finished blocks. |
| ACE-Step 1.5 song generation and editing | The Mac app checks Metal support before loading model weights. On unsupported or virtual GPUs missing the required features, AI Fill starts on CPU. Check **Compute devices** for the selected route. This check is independent of RVC. Linux uses Vulkan on compatible GPUs, including NVIDIA, with a CPU fallback. Quantized 2B-parameter diffusion models are downloaded on demand. |
| MIDI transcription | The Basic Pitch Core ML model requests all compute units on Apple Silicon. Apple's scheduler chooses supported CPU, GPU and Neural Engine operators. On Linux an accessible OpenVINO NPU is compiled and tested first, followed by ONNX CUDA or CPU. A failed provider probe falls back. |
| Speaker turns, UVR vocal isolation, GTCRN, Piper and mastering | Local CPU inference, streaming FFmpeg and Rust DSP. PixIT uses CUDA when available and CPU on Mac. |

**Compute devices** reports the host hardware. **Activity** reports the backend used by each job. Hardware support is model-specific. Core ML does not guarantee every layer uses the Neural Engine. A GeForce RTX GPU uses its CUDA or Vulkan path. The app does not require the user to install a CUDA toolkit. The NVIDIA driver must support the relevant runtime.

With the default model choices, the first music render downloads about 2.57 GB of weights. Songs with lyrics add a 710 MB local music language model that arranges a performance from the exact submitted text before audio synthesis. The first source-conditioned edit adds about 1.45 GB for a separate model. RVC has its own runtime and models. Long sessions need additional space for aligned WAVs and resumable blocks. Conversation processing uses 90-second windows, fixed cross-recording speaker references and compressed turn caches. Missing local speaker clusters are reconciled with voice embeddings and flagged for listening. RVC uses 12-second CUDA blocks and six-second CPU or Metal blocks, skips digital silence, retains the loaded model and caches each converted track separately.

Linux data defaults to `~/.local/share/voice-map`. macOS uses `~/Library/Application Support/Voice Map`. The studio listens on loopback with a per-session token. Model provisioning and catalog search are separate from recording processing. Linux seccomp and macOS sandbox profiles block external IP connections for audio workers and their child processes. The installed catalog works offline. Downloading new models or searching public repositories requires internet access. The optional PixIT installation on Mac can need Command Line Tools for a dependency.

## Türkçe

[Kurulum ve güncelleme](#install) · [Web Studio](https://tihulu.github.io/voice-map/) · [Masaüstü paketleri](https://github.com/Tihulu/voice-map/releases/latest)

### 0.7.19 ile ses ayırma ve dönüştürme

Güncel sonuç için **orijinal kaydı** açıp ayırma ve dönüştürme işlemlerini yeniden çalıştır. Önceden kaydettiğin kanalların ve WAV dosyalarının içeriği değişmez.

- Kısa yanıtların karıştığı kayıtlarda **Speakers → Group conversation** seç ve **Scan for missed overlap** açık kalsın. Aynı mikrofonda sürekli üst üste konuşanlar için **Overlapping voices** seçip kişi sayısını gir. **Speaker turns** geçişleri yumuşatır ve aynı bölümü iki kanala birden kopyalamaz. Eşzamanlı sesleri tek başına ayıramaz.
- Müzikten vokal ayırırken **Detailed · wide** ile başla. Sızıntı duyduğun bölümü **Strong · two passes** ile karşılaştır. Modelin hiçbir kanala atayamadığı ses artık **Other** kanalına veya eşliğe gidiyor.
- Tam sürümde konuşma için **Speech**, şarkı için **Singing** seç. İki önayar da seçtiğin konuşmacı kimliğini korur. Tüm perde takipçileri kayıt boyunca tek bir perde eğrisi kullanır. Aşırı transpozisyonda ses modeline giden perde 50–1100 Hz aralığında tutulur. Ses metalik geliyorsa eşleşen bir `.index` kullandığını kontrol et ve **Feature index influence** değerini sıfıra indirerek aynı bölümü karşılaştır.

### Platform seçimi

- **Windows, Intel Mac, Apple Silicon ve Linux** için 0.7.19 ile gelen Portable paketlerinde işlemcine göre `x64` veya `arm64` seç. Arşivin tamamını çıkar. Windows’ta `Voice Map Portable.exe`, macOS 14 ve üzerinde `Voice Map Portable.app`, Linux’ta `./voice-map-portable` ile aç. [Paket tablosu](#voice-map-portable)
- **iPhone ve iPad** için Safari’de Paylaş → Ana Ekrana Ekle yolunu izle. **Android** için Chrome menüsünden uygulamayı yükle veya ana ekrana ekle. İlk açılışı ve model indirmelerini internet bağlantısı varken yap. Çevrimdışı açılış için tarayıcının uygulama dosyalarını saklaması gerekir.
- **Portable ve Web Studio** ile ses kaydı, kanal düzenleme, vokal ayırma, referans sesle dönüştürme, Whisper Tiny ve WAV dışa aktarma kullanılabilir. Cihaz değiştirmeden önce projeyi `.vmap` olarak kaydet. Diğer cihazda **Open** ile aç. Modeller ve klasör izinleri ayrı kalır.
- **Tam sürüm** Apple Silicon Mac ile Debian, Ubuntu ve Pop!_OS x64 üzerinde çalışır. Kurulu `.pth` dosyaları, RVC eğitimi, ACE-Step ve Hex Helper bağlantısı için bu sürümü kullan. Portable ve tam sürümün ayarları ayrıdır.

### Toplu kanal düzenleme ve ana ses

**Arrangement** veya **Mixer** ekranında kutuları işaretle. Ctrl veya Cmd ile ayrı kanalları, Shift ile bir aralığı seçebilirsin. **±1 dB** kanalların birbirine göre ses dengesini korur. Seçimi birlikte susturabilir, solo dinleyebilir, çoğaltabilir, silebilir veya **To Production** ile aktarabilirsin. **Undo** tüm işlemi tek adımda geri alır.

**Bounce to track** seçimi tek stereo kanalda toplar ve kaynakları sessize alır. Seçim çubuğundaki **Export WAV** aynı karışımı proje uzunluğunda kaydeder. İkisi de sessize alınmış olanlar dahil işaretli tüm kanalları kullanır. **Master** yalnızca dinleme düzeyini değiştirir. Hoparlör düğmesi sesi kapatır, yüzdeye tıklamak düzeyi %100'e döndürür.

### Bölümler ve şarkı sözleri

**Music production → Sections** bölümünde kıta ve nakarat gibi kısımları **Add section** ile ekle. Zamanları saniye cinsinden düzenle, sözlerini yaz, **Repeat** ile tekrarla ve oklarla sırala. **Original** ile **Preview order** arasında geçerek karşılaştır. **Keep sections** listeyi saklar. **Apply order** tüm kanalları yalnızca listedeki aralıklardan oluşturur. **Undo** önceki düzeni geri getirir. Sözleri ve bölüm bilgilerini korumak için projeyi Music production içinde `.vmap` olarak kaydet ve orada aç.

### Vokali ve enstrümanları ayırma

Kanalın **⋯ → Separate stems → Vocals + instrumental** menüsünde **Separation quality** seç. Önce vokalin davul veya gitarla çakıştığı kısa bir bölümü dene. Vokali ve eşliği ayrı ayrı dinle.

- **Detailed · wide** varsayılan ayardır. Tiz sesleri daha ayrıntılı işler ve bölümler arasındaki geçişleri yumuşatır.
- **Strong · two passes** vokale enstrüman veya eşliğe vokal sızdığında denenebilir. İki geçiş daha uzun sürer. Kısık heceleri ve yankıların sonunu da bastırabilir.
- **Fast · standard** önceki modeli kullanır ve daha az bellek ister. Detailed ve Strong aynı **Spleeter Wide** paketini kullanır. Fast ayrı bir pakettir. Her paket ilk kullanımda yaklaşık 79 MB indirir.

**Song cover** ve **Replace singer** ekranlarında da kaliteyi seçebilirsin. Kalite değiştiğinde uygulama parçayı yeniden ayırır. Masaüstünde **All workflows → Vocal studio → Detailed** farklı bir modelle (UVR) iki geçiş yapar. **Isolate from this mix** içinde yalnızca **Vocals** seçiliyse ana vokal ve geri vokaller birlikte çıkar. Geri vokaller için ayrı bir kanal istiyorsan **Backing vocals** seçeneğini de işaretle. Özellikle yoğun mikslerde sesler birbirine sızabilir.

Yeni parçada **Channels after rendering → Selected instrument tracks → Isolate from this mix** seç. Duyduğun enstrümanları işaretle. Kulaklık düğmesi yalnızca o kanalı dinletir. Başka bir kanala geçtiğinde çalma konumu korunur. Birden fazla kanal aynı sesi taşıyorsa editör otomatik eklemeyi durdurup uyarı gösterir. Zamanı kaymış kopyalar ve hafif sızıntılar gözden kaçabilir.

Önceden üretilen kayıt için **Production tools → Latest takes → Split vocals + backing** veya masaüstünde **Split into 4 stems** seç. İkinci seçenek vokal, davul, bas ve diğer sesleri ayırır. **Separation quality** ile aynı kaydı başka bir ayarda tekrar ayırabilirsin. Şarkı yeniden üretilmez. Önceki kanallar korunur ve sessize alınır. **Undo** ile geri dönebilirsin.

### Yüksek ses ve cızırtı

0.7.15'te masaüstü uygulaması yeni kayıtları 24 bit WAV'a yazmadan önce 32 bit kayan noktalı ses üzerinde ölçer. Gerekirse iki kanalı birlikte kısar. Hedef üst sınırlar −2 dBTP ve yaklaşık −16 LUFS’tur. Ayrı enstrümanlar eklenirken toplam seviye de ölçülür. Eski bir dosya tek başına düşük seste bile cızırdıyorsa yeni sürümde tekrar üretmeyi dene. Kayda işlenmiş kırpılma sesi kısmakla düzelmez.

### Harici diskte model kaydı

0.7.15, model veya proje yazılırken geçici dosyayı açık tutar ve son durumunu kontrol eder. Doğrulanmış bir model önbelleğe kaydedilemezse mevcut işlem modelin bellekteki kopyasıyla devam edebilir. Sonraki işlemde tekrar indirme gerekebilir. **AI Market** üzerinden kurulum için dosyanın başarıyla kaydedilmesi gerekir.

### Şarkının vokalini değiştirme

**.pth ile orijinal perdeyi takip etme (0.7.19)**

1. Müzik ve vokal birlikteyse **Replace singer → Installed weight · RVC** seç. Temiz bir vokal kaydı için **Voice map → Solo voice** kullan. Web editöründe bu işlem için güncel masaüstü motoruna bağlan.
2. F0 destekli bir model seçip **Singing** düğmesine bas. Bu önayar önceki perde, ses bölgesi ve formant ayarlarını sıfırlar. Seçtiğin modeli ve konuşmacı kimliğini korur. Kendi ayarlarını korumak için yalnızca **RVC settings → Pitch tracker → Singing · follow source** seç.
3. Şarkıda perdenin kaydığı bölüme gel. **Preview 6 s** ile **Original** ve **New vocal** arasında geçerek dinle. Başlangıçta transpoze, ince akort, hedef ses bölgesi ve perde düzeltmesi sıfır, **Pitch expression** 1× olsun.

Yeni takip modu RMVPE tahminini Praat ve vokalin dalga biçimiyle kontrol eder. Örtüşen ses bloklarında aynı perde eğrisini kullanır. Dönüştürülen vokalde kalıcı kayma algılarsa o bölümü düzeltmeyi dener. Yalnızca yeniden ölçtüğünde hedefe yaklaştığını doğruladığı bölümlerde düzeltmeyi uygular. Kayıtta başka sesler varsa veya modelin eğitim aralığı dar ise bazı hatalar kalabilir.

Doğrudan denemek için yan menüden **Song cover** ekranını aç. Şarkıyı ve kullanma iznin olan temiz bir ses örneğini seç. İstersen **Record a voice** ile mikrofondan kaydet. **Make cover** düğmesine bas. **Full song** ile şarkının tamamını, **New vocal** ile yalnızca yeni vokali dinleyebilir ve ikisini ayrı WAV dosyaları olarak kaydedebilirsin. **Clear** geçici dosyaları temizler. Açık projendeki kanallar değişmez.

Kendi sesini veya kullanma iznin olan bir sesi seç. Arka vokaller ana vokalle birlikte ayrılabildiği için sonucu dinlerken nakaratı da kontrol et.

- **Kurulu bir RVC modelin varsa** masaüstünde **All workflows → Vocal studio → Replace singer and rebuild the mix** yolunu izle. Şarkıyı **Source audio or video**, hedef sesi **Output voice** alanında seç ve **Process vocal** düğmesine bas. Birleştirilmiş kayıt `song-mix.wav`, yeni vokal `voice_1.wav` ve eşlik `accompaniment.wav` olarak **Project folder** altında saklanır. [Model ekleme ve ses ayarları](#replace-a-singer-or-create-a-voice-weight)
- **Kısa bir ses kaydın varsa** Web Studio’da veya 0.7.14 ve üzeri masaüstü sürümünde **Quick start → Replace singer** ile şarkıyı aç. **Choose reference recording** ile müziksiz bir ses örneği seç. İmleci vokalin duyulduğu bir yere getir. **Preview 6 s** ile orijinali ve yeni miksi karşılaştır. **New vocal** yalnızca yeni vokali, **Backing** ise eşliği dinletir. **Vocal level** ile vokalin seviyesini ayarlayıp **Update preview** ile tekrar dinleyebilirsin.
- **Mikrofonla kendi sesini kullanmak için** **Record reference → Start recording** seç. Müziksiz kısa bir cümle söyle. Kayıt en fazla 20 saniye sürer. Dinledikten sonra **Use recording** ile onayla veya **Record again** ile tekrarla. Referans kaydı mikse eklenmez.
- **Yalnızca yeni vokal için** **New vocal only · WAV → Save vocal WAV** seç. Ses modelinin özgün seviyesi ve örnekleme hızı korunur.
- **Tek dosya için** varsayılan **Save song WAV** düğmesine bas. Yalnızca yeni vokal ve eşlik 44,1 kHz, 24 bit stereo WAV olarak kaydedilir. **İki ayrı kanal için** **Output → Two editable tracks → Replace singer** seç. Orijinal kanal sessize alınır. **Undo** önceki miksi geri getirir.

Aynı şarkıda başka bir ses denerken uygulama son vokal ve eşlik ayrımını yeniden kullanır. Şarkı için 256 MiB, önizleme için 8 MiB sınırı vardır. Bu sınırı aşan kayıtlar yeniden ayrılır. Geçici ayrımı silmek için **Separation cache → Clear separated audio** seç.

Açık bir projede kanalın **⋯ → Replace singer** menüsünü veya **Voice map → Full song** seçeneğini kullan. Zaman aralığı seçili olsa bile şarkının tamamı işlenir. İlk kullanımda ayırma ve OpenVoice modelleri için yaklaşık 113 MB indirilir. İşlem cihazında yapılır. Kaydedilen `.vmap` projesi referans kaydını da içerir. [Çıktı seçenekleri](#full-song-preview)

**Harici diske kayıt** için ana editörde **Engine settings → Storage → Projects and exports** klasörünü seç. **Models** ayrı bir ayardır. Production Studio kendi **Project folder** seçimini kullanır. [Klasör izinleri ve model taşıma](#save-to-an-external-drive)

**Hex Helper altyazıları** için **Geçmiş** bölümünde zaman damgalı bir kaydı seç. **Dışa aktar** menüsünde JSON veya varsa SRT biçimini seçip **Kopyayı kaydet** düğmesine bas. Voice Map'te aynı kaydı seçip **Transcript → Import Hex JSON, SRT or VTT** ile aç. Kelimeye tıklayarak kaydın o bölümüne gidebilirsin.

## Build and verification

Use Rust 1.91.1 or later. Run `rustup target add wasm32-unknown-unknown` and `python3 packaging/build-web.py` to produce the distributable site in `target/web`. Serve that directory with `python3 -m http.server -d target/web 8000`. Run `cargo run --release -- --headless` for the native production server. Build the native music helper with `packaging/build-music.sh metal`, `vulkan` or `cpu`; for a Mac source build also run `bash packaging/build-metal-check.sh`. Source runs can set `VM_MUSIC_BIN` to the resulting `target/native-music/ace-synth`. `packaging/build-linux.sh` creates a `.deb`, and `packaging/build-mac.sh` creates and verifies a native DMG. The helper is built from pinned ACE-Step C++ and GGML revisions; licenses are included in both packages.

After building the site, run `python3 packaging/build-portable.py --smoke` on a desktop with Python 3.10+ and curl. Windows can use `py -3` instead of `python3`. macOS packaging also uses Swift, iconutil and codesign. The builder reads the pinned Electron SHA-256 values from `packaging/electron.sha256`. For cross-packaging Windows from Linux, use `--target win32-x64` or `--target win32-arm64` and omit `--smoke`. Output goes to `dist/`. The Portable workflow checks six OS and architecture pairs, launches the local arranger in Electron, and verifies storage and master volume before uploading each archive.

The release workflow launches the packaged Electron app, verifies its Rust IPC and browser WASM, exercises the installed native app, local microphone capture in Chromium, source separation, partial speaker recovery, RVC training and conversion, then runs the published one-line installer on Debian and Apple Silicon. Production tests exercise two-language cast narration, noise reduction, pitch-to-MIDI, real source-conditioned audio edits and sample-exact A/B and continuation exports. Deterministic fixtures verify music request fields and replay. Manually dispatched builds also exercise the sung-lyrics generation path. Physical RTX 5080/M4 throughput and third-party voice-model quality vary with the hardware and material.

[RVC WebUI control reference](https://github.com/RVC-Project/Retrieval-based-Voice-Conversion-WebUI) · [Applio/RVC](https://github.com/IAHispano/Applio) · [Sherpa-ONNX](https://github.com/k2-fsa/sherpa-onnx) · [PixIT](https://huggingface.co/pyannote/speech-separation-ami-1.0) · [Piper voices](https://huggingface.co/rhasspy/piper-voices) · [Basic Pitch](https://github.com/spotify/basic-pitch) · [ACE-Step 1.5 native engine](https://github.com/ServeurpersoCom/acestep.cpp) · [Quantized music weights](https://huggingface.co/Serveurperso/ACE-Step-1.5-GGUF)


### Editor checks

Run `node tests/storage.cjs`, `node tests/model_store.mjs web`, `node tests/browser-folders.mjs web`, `node tests/studio_voice.mjs web` and `python3 tests/model_home.py target/debug/voice-map` for storage and speech processing checks. After building the site, run `python3 tests/web_studio.py target/web`, `python3 tests/tune_smoke.py target/web`, `node tests/repair_smoke.mjs target/web` and `node tests/aiff.mjs target/web` with Chromium and Node 22.7 or later. These offline checks include selection boundaries, paired undo, stereo alignment, pitch tracking, gating and dry/wet mixing. For an optional speech separation check with your own recordings, supply the two verified model files named `ConvTasNet.onnx` and `WeSpeaker.onnx` in a directory and run `node tests/duet.mjs target/web /path/to/models speaker-a.wav speaker-b.wav`. The two speech recordings should feature distinct voices.
