// Keep buttons mounted while progress events arrive. History retains only text.
export function jobTray(queue, $) {
  const list = $("jobList"), drawer = $("jobDrawer"), toggle = $("jobToggle");
  const history = $("jobHistory"), rows = new Map();
  const element = (tag, cls, text) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  function expand(open) {
    drawer.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  }
  toggle.onclick = () => expand(drawer.hidden);
  $("jobClose").onclick = () => expand(false);
  $("clearJobs").onclick = () => { history.replaceChildren(); update(); };
  function progress(el, value) {
    if (Number.isFinite(value)) el.value = Math.max(0, Math.min(1, value));
    else el.removeAttribute("value");
  }
  function rowFor(job) {
    if (rows.has(job)) return rows.get(job);
    const row = element("div", "jobRow");
    row.dataset.track = job.targets[0]?.id || "";
    const info = element("div","jobInfo"), title = element("strong","",job.title);
    title.title = job.title;
    const note = element("span","jobNote"), meter = element("progress","");
    meter.setAttribute("aria-label",job.title);
    const pause = element("button","jobPause"), cancel = element("button","jobCancel","Cancel");
    cancel.onclick = () => queue.cancel(job);
    pause.onclick = () => job.pause?.();
    info.append(title,note,meter);
    row.append(info,pause,cancel);
    list.append(row);
    rows.set(job, {row,note,meter,pause,cancel});
    return rows.get(job);
  }
  function pauseButton(el, job) {
    el.hidden = !job.pause;
    el.disabled = job.state === "stopping" || job.state === "pausing";
    el.textContent = job.state === "paused" ? "Resume" :
      job.state === "pausing" ? "Pausing…" : "Pause";
  }
  function update(receipt) {
    if (receipt) {
      const item = element("div","jobReceipt");
      item.classList.toggle("failed",receipt.failed);
      item.append(element("strong","",receipt.title),element("span","",receipt.message));
      history.prepend(item);
      while (history.children.length > 8) history.lastChild.remove();
    }
    const jobs = queue.pending;
    for (const [j, {row}] of rows) if (!jobs.includes(j)) {
      row.remove();
      rows.delete(j);
    }
    const waiting = jobs.filter(j => j.state === "queued").length;
    const running = jobs.length - waiting;
    const count = jobs.length;
    toggle.textContent = count ? "Jobs · " + count : "Jobs";
    toggle.classList.toggle("working",!!count);
    $("clearJobs").hidden = !history.children.length;
    $("jobEmpty").hidden = !!count || !!history.children.length;
    $("jobSummary").textContent = count ? running + " active · " + waiting + " queued" : "Recent jobs";
    for (const job of jobs) {
      const {row,note,meter,pause,cancel} = rowFor(job);
      row.dataset.state = job.state;
      const f = job.fraction;
      note.textContent = job.state === "queued" ? "Queued" : job.state === "stopping" ? "Stopping…" :
        job.state === "paused" ? "Paused" : (Number.isFinite(f) ? Math.round(f*100)+"% · " : "") + job.message;
      meter.hidden = job.state === "queued";
      progress(meter,f);
      pauseButton(pause,job);
      cancel.disabled = job.state === "stopping";
    }
    const first = jobs.find(j=>j.state !== "queued");
    $("progress").hidden = !first;
    $("cancel").hidden = !first || count > 1;
    // A previous handler can otherwise retain an entire completed session.
    $("cancel").onclick = $("pauseJob").onclick = null;
    $("pauseJob").hidden = true;
    $("dismiss").hidden = !!count;
    $("showJobs").hidden = count < 2;
    $("showJobs").onclick = () => { expand(true); toggle.scrollIntoView({block:"nearest"}); };
    if (first) {
      $("activity").hidden = false;
      $("activity").classList.remove("error");
      $("activityText").textContent = count > 1 ? $("jobSummary").textContent + " · " + first.message : first.message;
      progress($("progress"),first.fraction);
      if (count === 1) {
        pauseButton($("pauseJob"),first);
        $("pauseJob").onclick = () => first.pause?.();
        $("cancel").onclick = () => queue.cancel(first);
      }
    }
  }
  return update;
}
