HR & Payroll - Fingerprint Bridge (for each PC with a fingerprint reader)
=========================================================================
Why: the HR portal in the browser talks to the USB fingerprint reader through this small program
(ws://127.0.0.1:15896). Without it, or without the portal address in its allow-list, the Biometric page
stays on "Connecting..." and the browser console shows "WebSocket connection to ws://127.0.0.1:15896 failed".

Install (on the PC where the browser is opened and the reader is plugged in):
  1. Plug in the reader and install its driver (U.are.U 4500: HID DigitalPersona driver;
     SecuGen Hamster: SecuGen USB driver). Device Manager must show it without a yellow mark.
  2. Extract this whole zip, right-click Setup-Bridge.cmd -> Run as administrator.
  3. Type the portal address exactly as in the browser address bar, e.g. http://170.101.101.55:8080
     (several addresses: separate with commas). After switching the portal to https, run Test-Bridge.cmd:
     it sees the new address the browser uses and offers to add it.
  4. Wait for "Fingerprint bridge is installed". Close the browser completely, open it again,
     go to Time & Attendance -> Biometric devices: it should say Connected.

Installed to C:\HRPayroll-Bridge and started at every Windows login for all users.
Test later:  C:\HRPayroll-Bridge\Test-Bridge.cmd (Run as administrator)
Add another portal address:  run Setup-Bridge.cmd again.
Remove:  C:\HRPayroll-Bridge\Uninstall-Bridge.cmd (Run as administrator)
Which kit is installed:  C:\HRPayroll-Bridge\VERSION.txt (also shown by Setup-Bridge.cmd and Test-Bridge.cmd).
The zip name carries the same number: HRPayroll-Fingerprint-Bridge-<number>.zip