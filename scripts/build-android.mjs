import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const androidDir = path.join(projectRoot, "android");
const isWindows = process.platform === "win32";
const javaHome = process.env.JAVA_HOME?.trim() || "D:/Tools/JDK/jdk-21.0.13.1";

function run(command, args, options = {}) {
  console.log(`\n> ${command} ${args.join(" ")}`);
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? projectRoot,
    stdio: "inherit",
    env: { ...process.env, ...(options.env ?? {}) },
  });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const signingFile = path.join(androidDir, "signing.properties");
if (!existsSync(signingFile)) {
  console.error(
    "Missing android/signing.properties. Configure the fixed release keystore there first; refusing to build an unsigned APK.",
  );
  process.exit(1);
}

run(process.execPath, [path.join(projectRoot, "scripts", "build-static.mjs")]);

const capacitorCli = path.join(projectRoot, "node_modules", "@capacitor", "cli", "bin", "capacitor");
run(process.execPath, [capacitorCli, "sync", "android"]);

const outputDir = path.join(androidDir, "app", "build", "outputs", "apk", "release");
const gradleApk = path.join(outputDir, "app-release.apk");
const compatApk = path.join(outputDir, "app-release-signed.apk");
for (const stale of [
  gradleApk,
  compatApk,
  `${compatApk}.idsig`,
  path.join(outputDir, "app-release-unsigned.apk"),
]) {
  if (existsSync(stale)) rmSync(stale, { force: true });
}

const wrapperJar = path.join(androidDir, "gradle", "wrapper", "gradle-wrapper.jar");
const javaExecutable = path.join(javaHome, "bin", isWindows ? "java.exe" : "java");
run(
  javaExecutable,
  ["-classpath", wrapperJar, "org.gradle.wrapper.GradleWrapperMain", "assembleRelease", "--console=plain"],
  { cwd: androidDir, env: { JAVA_HOME: path.normalize(javaHome) } },
);

if (!existsSync(gradleApk)) {
  console.error(`Expected signed APK not found: ${gradleApk}`);
  console.error("Check android/signing.properties and the Gradle signingConfig output.");
  process.exit(1);
}
copyFileSync(gradleApk, compatApk);

console.log(
  `\nAndroid release APK ready (signed with the fixed keystore from android/signing.properties):\n  ${gradleApk}\n  ${compatApk}`,
);
