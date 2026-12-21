// Builds the Google Play bundle (and an installable APK) of the employee app:
//   web build -> npx cap sync android -> gradle bundleRelease + assembleRelease, signed with android/keystore.properties.
// Output: dist-android/BinIshaq-HR-Suite-<versionName>-<versionCode>.aab / .apk
// Capacitor 8 needs Java 21: JAVA21_HOME, or Android Studio's bundled JBR, is used when JAVA_HOME is older.
import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';

const root = process.cwd();
const android = path.join(root, 'android');
const run = (command, options = {}) => execSync(command, { stdio: 'inherit', ...options });

const javaMajor = home => {
  // `java -version` prints to stderr.
  const result = spawnSync(path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java'), ['-version'], { encoding: 'utf8' });
  return Number(`${result.stderr || ''}${result.stdout || ''}`.match(/version "(\d+)/)?.[1] || 0);
};
const candidates = [process.env.JAVA21_HOME, process.env.JAVA_HOME, 'C:/Program Files/Android/Android Studio/jbr',
  '/Applications/Android Studio.app/Contents/jbr/Contents/Home', '/opt/android-studio/jbr'].filter(Boolean);
const javaHome = candidates.find(home => fs.existsSync(home) && javaMajor(home) >= 21);
if (!javaHome) { console.error('Java 21 not found. Install Android Studio or set JAVA21_HOME.'); process.exit(1); }

if (!fs.existsSync(path.join(android, 'keystore.properties'))) {
  console.error('android/keystore.properties is missing: the bundle would be unsigned and Play would refuse it.');
  process.exit(1);
}
const gradle = fs.readFileSync(path.join(android, 'app', 'build.gradle'), 'utf8');
const versionCode = gradle.match(/versionCode\s+(\d+)/)[1];
const versionName = gradle.match(/versionName\s+"([^"]+)"/)[1];

// The phone app is one build for every company: no fixed server address in it (see src/data/apiBase.ts).
run('npm run build', { env: { ...process.env, VITE_API_BASE_URL: '' } });
run('npx cap sync android');
const gradlew = JSON.stringify(path.join(android, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew'));
run(`${gradlew} bundleRelease assembleRelease --no-daemon`, { cwd: android, env: { ...process.env, JAVA_HOME: javaHome } });

const out = path.join(root, 'dist-android');
fs.mkdirSync(out, { recursive: true });
const base = `BinIshaq-HR-Suite-${versionName}-${versionCode}`;
fs.copyFileSync(path.join(android, 'app/build/outputs/bundle/release/app-release.aab'), path.join(out, `${base}.aab`));
fs.copyFileSync(path.join(android, 'app/build/outputs/apk/release/app-release.apk'), path.join(out, `${base}.apk`));
console.log(`\n${path.join(out, `${base}.aab`)}  (upload to Google Play)\n${path.join(out, `${base}.apk`)}  (install directly on a phone)`);
