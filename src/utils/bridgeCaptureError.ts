// What to do when the fingerprint bridge (tools/uru4500-bridge) reports a failed capture.
// The bridge's message holds no template or personal data, only the reader's result, so it is safe to show.

export function bridgeErrorText(msg: { error?: unknown; message?: unknown }): string {
  const text = typeof msg.error === 'string' && msg.error ? msg.error
    : typeof msg.message === 'string' ? msg.message : '';
  return text.trim() || 'The fingerprint bridge reported an error without details.';
}

/** A short, plain-language next step for a bridge capture error. */
export function bridgeErrorHint(error: string): string {
  // "U.are.U reader: … | SecuGen reader: …" — the bridge tried both. A SecuGen failure there usually only means this
  // PC has no SecuGen reader; the U.are.U part says what went wrong with the reader that is plugged in, unless no
  // U.are.U reader was found at all.
  const both = /U\.ARE\.U READER:(.*)\|\s*SECUGEN READER:/i.exec(error);
  const e = (both && !/NO .*READER|NOT DETECTED/i.test(both[1]) ? both[1] : error).toUpperCase();
  if (e.includes('NOT_IMPLEMENTED')) {
    return 'The U.are.U reader was read, but this PC\'s fingerprint bridge cannot make a template from it. Install the latest fingerprint bridge (Setup-Bridge.cmd), unplug and replug the reader, and scan again; if it still fails, send C:\\HRPayroll-Bridge\\bin\\bridge.log to support.';
  }
  if (e.includes('BUSY') || e.includes('EXCLUSIVE') || e.includes('IN USE')) {
    return 'The reader is in use by another program. Close the attendance kiosk, DigitalPersona or SecuGen software, and other browser tabs with this page on this PC, then scan again.';
  }
  if (e.includes('TIMED_OUT') || e.includes('TIMEOUT') || e.includes('NO_FINGER') || e.includes('CANCELED')) {
    return 'No finger was read. Press Scan, then place the finger flat on the glass within 30 seconds and hold it still until the reader light goes off.';
  }
  if (e.includes('SGFPLIB') || e.includes('FDXSDKPRO') || e.includes('SECUGEN DRIVER') || e.includes('RUNTIME FILES')) {
    return 'The SecuGen driver is missing on this PC. Install the SecuGen Hamster Pro driver (FDx SDK Pro runtime), unplug and replug the reader, then scan again.';
  }
  if (e.includes('NO FINGERPRINT READER WAS DETECTED') || e.includes('NO U.ARE.U READER')) {
    return 'Windows sees no reader. Plug it into another USB port, install its driver (DigitalPersona U.are.U or SecuGen), then press the refresh button.';
  }
  if (e.includes('TEMPLATE EXTRACTION') || e.includes('QUALITY')) {
    return 'The fingerprint image was too poor. Clean the glass and the finger, press a little more firmly, and scan again.';
  }
  if (e.includes('READER OPEN FAILED') || e.includes('DEVICE_FAILURE')) {
    return 'The reader could not be opened. Unplug and replug it; if it keeps failing, reinstall the DigitalPersona U.are.U driver and restart the PC.';
  }
  return 'Check the reader cable and driver. The full reason is also in C:\\HRPayroll-Bridge\\bin\\bridge.log on this PC.';
}
