#!/usr/bin/env python3
"""Set Android version metadata and optionally wire Codemagic release signing."""
from __future__ import annotations

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
GRADLE_FILE = ROOT / "android" / "app" / "build.gradle"
NATIVE_CONFIG = ROOT / "public" / "native-config.js"


def main() -> None:
    if not GRADLE_FILE.is_file():
        raise SystemExit(f"Не найден файл Android Gradle: {GRADLE_FILE}")

    native_config = NATIVE_CONFIG.read_text(encoding="utf-8")
    version_match = re.search(
        r"NEXT_APP_VERSION\s*=\s*['\"]([^'\"]+)['\"]", native_config
    )
    if not version_match:
        raise SystemExit("Не удалось прочитать NEXT_APP_VERSION из public/native-config.js")

    version_name = version_match.group(1)
    # Увеличивайте число при каждой новой Android-сборке.
    version_code = 1
    source = GRADLE_FILE.read_text(encoding="utf-8")

    source, code_count = re.subn(
        r"(?m)^(\s*versionCode\s*=?\s*)\d+",
        lambda match: match.group(1) + str(version_code),
        source,
        count=1,
    )
    source, name_count = re.subn(
        r"(?m)^(\s*versionName\s*=?\s*)['\"][^'\"]+['\"]",
        lambda match: match.group(1) + '"' + version_name + '"',
        source,
        count=1,
    )
    if code_count != 1 or name_count != 1:
        raise SystemExit("Не удалось задать versionCode/versionName в android/app/build.gradle")

    if "--release" in sys.argv:
        if "signingConfigs" in source and "nextchat_release_keystore" in source:
            raise SystemExit("В Gradle уже обнаружена конфигурация релизной подписи; проверьте её вручную.")
        signing_block = '''    signingConfigs {
        release {
            storeFile file(System.getenv("CM_KEYSTORE_PATH"))
            storePassword System.getenv("CM_KEYSTORE_PASSWORD")
            keyAlias System.getenv("CM_KEY_ALIAS")
            keyPassword System.getenv("CM_KEY_PASSWORD")
        }
    }

'''
        source, build_types_count = re.subn(
            r"(?m)^(\s*)buildTypes\s*\{",
            lambda match: signing_block + match.group(1) + "buildTypes {",
            source,
            count=1,
        )
        source, release_count = re.subn(
            r"(buildTypes\s*\{\s*release\s*\{)",
            r"\1\n            signingConfig signingConfigs.release",
            source,
            count=1,
        )
        if build_types_count != 1 or release_count != 1:
            raise SystemExit("Не удалось подключить release-подпись в Gradle")

    GRADLE_FILE.write_text(source, encoding="utf-8")
    mode = "release" if "--release" in sys.argv else "debug"
    print(f"Android {mode}: versionName={version_name}, versionCode={version_code}")


if __name__ == "__main__":
    main()
