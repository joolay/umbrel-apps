/* Smart buffering: how much video to have ready before starting (and before resuming after a stall), from how fast the torrent is downloading
   compared with how fast the video plays (its bitrate). Pure functions, so they can be tested without a player. */
var Buf = (function () {
  function fmtSpeed(bps) { if (!(bps > 0)) return ''; return bps >= 1e6 ? (bps / 1e6).toFixed(1) + ' MB/s' : Math.round(bps / 1e3) + ' KB/s'; }
  var CAP = 90;                                           // never ask a TV to hold more than this many seconds
  /* in:  {bitrate: bytes/s of the file, speed: torrent download bytes/s, fill: seconds of video buffered per second (measured), duration, mode, hls}
     out: {ratio, startSecs, resumeSecs, lowSecs, maxWait, slow, note}
     ratio = how many times faster than real time the data arrives (2 = twice as fast as the video plays) */
  function plan(i) {
    var mode = i.mode || 'auto', ratio = null;
    if (i.speed > 0 && i.bitrate > 0) ratio = i.speed / i.bitrate;
    else if (i.fill != null && i.fill >= 0) ratio = i.fill;
    var start, resume, low, slow = false, note = '';
    if (ratio === null) { start = 10; resume = 20; low = 3; note = 'measuring the download speed'; }
    else if (ratio >= 4) { start = 5; resume = 8; low = 2; }
    else if (ratio >= 2) { start = 10; resume = 15; low = 3; }
    else if (ratio >= 1.2) { start = 20; resume = 30; low = 4; }
    else if (ratio >= 0.9) { start = 35; resume = 45; low = 5; }
    else {                                                   // slower than real time: it cannot be smooth all the way, so buffer what is needed to get through the film
      // seconds that must be in hand so that the rest of the download can finish before the playhead catches up: duration x (1 - ratio), with a margin
      var need = i.duration > 0 ? i.duration * (1 - ratio) * 1.1 + 10 : 60;
      start = Math.max(25, Math.min(60, Math.round(need))); resume = Math.max(30, start); low = 6; slow = true; note = 'the download is slower than the video plays';
    }
    var k = mode === 'quick' ? 0.5 : mode === 'safe' ? 1.7 : 1;
    start = Math.round(Math.min(CAP, start * k)); resume = Math.round(Math.min(CAP, resume * k)); low = Math.round(Math.max(2, low * (mode === 'safe' ? 1.5 : 1)));
    // how long it is reasonable to wait for the start buffer to fill; slower downloads get longer, but never forever
    var r = ratio === null ? 1 : Math.max(0.3, ratio), maxWait = Math.round(Math.max(12, Math.min(slow ? 90 : 45, start / r * 1.3 + 6)));
    return { ratio: ratio, startSecs: start, resumeSecs: resume, lowSecs: low, maxWait: maxWait, slow: slow, note: note };
  }
  /* How long until playback can start: seconds still to be buffered / how fast video arrives (seconds of video per second: measured fill rate, else the
     download speed against the bitrate). Never more than the time left before the player starts anyway (maxWait). null = not known yet.
     in: {ahead, target, fill, ratio, waited, maxWait} */
  function eta(i) {
    var left = Math.max(0, (i.target || 0) - (i.ahead || 0)); if (left <= 0) return 0;
    var rate = i.fill > 0.05 ? i.fill : i.ratio > 0.05 ? i.ratio : 0;
    if (!rate) return null;
    var t = left / rate, cap = i.maxWait > 0 ? Math.max(1, i.maxWait - (i.waited || 0)) : t;
    return Math.max(1, Math.ceil(Math.min(t, cap)));
  }
  function fmtEta(s) { s = Math.max(0, Math.round(s)); if (s < 60) return s + ' s'; var m = Math.floor(s / 60), r = s % 60; return m + ' min' + (r ? ' ' + r + ' s' : ''); }
  /* Significant buffering trouble with the current source: it has had to stop and rebuild its buffer twice or more, or it is slower than the film and still filling after 15 s. */
  function troubled(i) { return (i.rebufs || 0) >= 2 || (!!i.slow && (i.waited || 0) >= 15); }
  /* The torrent's people, as the streaming server reports them: connected, how many of those are actually sending data (unchoked), and how many it knows of.
     A swarm can show thousands of seeders at the tracker and still only have a few that talk to this server. in: {conn, sending, known} out: "3 connected (1 sending) \u00b7 120 known" */
  function peerText(i) {
    var c = i.conn > 0 ? i.conn : 0, snd = i.sending > 0 ? i.sending : 0, k = i.known > 0 ? i.known : 0;
    if (!c && !snd && !k) return 'no peers yet';
    var t = (c || snd) + ' connected'; if (c) t += ' (' + snd + ' sending)'; if (k) t += ' \u00b7 ' + k + ' known';
    return t;
  }
  return { peerText: peerText, troubled: troubled, plan: plan, fmtSpeed: fmtSpeed, eta: eta, fmtEta: fmtEta };
})();
if (typeof module !== 'undefined') module.exports = Buf;
