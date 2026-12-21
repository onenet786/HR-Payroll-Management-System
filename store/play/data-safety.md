# Play Console -> App content -> Data safety: answers

Data is sent only to the employer's own HR server (the address in the connection code). The developer does not
receive it. All traffic is HTTPS (cleartext is blocked).

| Data type | Collected | Shared | Purpose | Optional? |
|---|---|---|---|---|
| Name, employee code, e-mail, phone (Personal info) | Yes | No | App functionality, account management | No |
| Precise location | Yes, only at the moment of a mobile attendance punch | No | App functionality (attendance location proof) | Yes (only staff authorised for mobile attendance) |
| Photos (face photo at punch) | Yes | No | App functionality, fraud prevention | Yes (camera or fingerprint) |
| Fingerprint | No: the phone's own fingerprint check is used; no fingerprint data leaves the phone | - | - | - |
| Salary / payslip data (Financial info: other) | Yes (viewed) | No | App functionality | No |
| Files and docs (evidence attached to a correction request) | Yes | No | App functionality | Yes |

- Data is encrypted in transit: **Yes**.
- Users can request deletion: **Yes**, through their employer's HR department (the employer controls the account).
- Permissions declared: INTERNET, CAMERA, ACCESS_FINE_LOCATION, ACCESS_COARSE_LOCATION, USE_BIOMETRIC.
- Location is not collected in the background.
