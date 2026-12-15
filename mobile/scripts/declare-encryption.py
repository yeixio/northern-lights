#!/usr/bin/env python3
"""File the app's export compliance answers and attach them to a build.

The app uses non-exempt encryption (secret chats), so Apple holds every
build, TestFlight included, until it is linked to an app encryption
declaration. Until Apple issues a compliance code the Info.plist can't say so
itself (uploads are refused with 90592), so this marks the build as using
encryption when the upload left it unanswered. This waits for Apple to process the build, reuses the app's
declaration when its answers still match packaging/appstore/encryption.json
(or files a new one), and links the build to it.

Uses the App Store Connect API key:
  ASC_API_KEY_ID, ASC_API_ISSUER_ID, ASC_API_KEY (path to the .p8)

  APPSTORE_VERSION    the build's version, such as 1.2.0 (required)
  IOS_BUILD_NUMBER    the build; the newest build of the version when empty
  APPSTORE_BUNDLE_ID  defaults to com.yeix.northernlights
  BUILD_WAIT_MINUTES  how long to wait for processing (default 60)

Running it twice is harmless.

With --plist-code PATH it runs before the archive instead: once Apple has
approved a declaration it issues an export compliance code, and uploads are
refused (error 90592) unless the Info.plist carries it as
ITSEncryptionExportComplianceCode. This writes that code into PATH when the
app has one, and lists the app's declarations so a refusal is easy to read.
"""

from __future__ import annotations

import importlib.util
import json
import os
import subprocess
import sys
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent
ANSWERS = HERE.parent.parent / "packaging" / "appstore" / "encryption.json"
FIELDS = ("appDescription", "containsProprietaryCryptography", "containsThirdPartyCryptography", "availableOnFrenchStore")
# Declarations a build can still be linked to.
USABLE_STATES = {"CREATED", "IN_REVIEW", "APPROVED"}


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


asc = load("asc", "asc.py")
meta_push = load("push_appstore_metadata", "push-appstore-metadata.py")
submit = load("submit_appstore", "submit-appstore.py")
api, AppleError, jwt = asc.api, asc.AppleError, asc.jwt


def answers() -> dict:
    data = json.loads(ANSWERS.read_text())
    return {k: data[k] for k in FIELDS}


def needs_declaration(wanted: dict) -> bool:
    """Whether Apple wants a declaration for these answers. Standard algorithms
    from third-party libraries need one only for the French store: Apple refuses
    to file any other (409, "Cannot create appEncryptionDeclarations unless
    either containsProprietaryCryptography is True or
    containsThirdPartyCryptography and availableOnFrenchStore are both True"),
    and App Store Connect's own questions then mark the build exempt."""
    return bool(wanted["containsProprietaryCryptography"]) or (
        bool(wanted["containsThirdPartyCryptography"]) and bool(wanted["availableOnFrenchStore"])
    )


def declarations(token: str, app_id: str) -> list:
    """The app's iOS encryption declarations (apps have no such relationship path)."""
    query = urllib.parse.urlencode({"filter[app]": app_id, "filter[platform]": "IOS", "limit": "200"})
    return api(token, "GET", f"/v1/appEncryptionDeclarations?{query}").get("data") or []


def declaration_for(token: str, app_id: str, wanted: dict) -> str:
    """The id of the app's declaration with these answers, filed now if there is none."""
    for d in declarations(token, app_id):
        a = d.get("attributes") or {}
        if a.get("appEncryptionDeclarationState") in USABLE_STATES and all(a.get(k) == wanted[k] for k in FIELDS):
            print(f"Using encryption declaration {d['id']} ({a.get('appEncryptionDeclarationState')})")
            return d["id"]
    created = api(token, "POST", "/v1/appEncryptionDeclarations", {
        "data": {
            "type": "appEncryptionDeclarations",
            "attributes": wanted,
            "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
        }
    })["data"]
    print(f"Filed encryption declaration {created['id']} ({(created.get('attributes') or {}).get('appEncryptionDeclarationState')})")
    return created["id"]


def plist_code(plist: str) -> None:
    for name in ("ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "ASC_API_KEY"):
        if not os.environ.get(name):
            raise SystemExit(f"Set {name} to look up the export compliance code")
    wanted = answers()
    if not needs_declaration(wanted):
        # No declaration to wait for: say so in the build, as App Store
        # Connect's answers would, and it is ready for review at once.
        for key in ("ITSAppUsesNonExemptEncryption", "ITSEncryptionExportComplianceCode"):
            subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Delete :{key}", plist], capture_output=True)
        subprocess.run(["/usr/libexec/PlistBuddy", "-c", "Add :ITSAppUsesNonExemptEncryption bool false", plist], check=True)
        print("encryption.json needs no declaration (standard algorithms, not in France); set ITSAppUsesNonExemptEncryption to false")
        return
    bundle_id = os.environ.get("APPSTORE_BUNDLE_ID") or "com.yeix.northernlights"
    token = jwt()
    app = meta_push.app_with_bundle_id(
        api(token, "GET", "/v1/apps?" + urllib.parse.urlencode({"filter[bundleId]": bundle_id})), bundle_id
    )
    approved = []
    for d in declarations(token, app["id"]):
        a = d.get("attributes") or {}
        matches = all(a.get(k) == wanted[k] for k in FIELDS)
        print(
            f"Declaration {d['id']}: {a.get('appEncryptionDeclarationState')}, code {a.get('codeValue') or 'none'}, "
            f"proprietary={a.get('containsProprietaryCryptography')} third-party={a.get('containsThirdPartyCryptography')} "
            f"France={a.get('availableOnFrenchStore')}, {'matches' if matches else 'differs from'} encryption.json"
        )
        if a.get("appEncryptionDeclarationState") == "APPROVED" and a.get("codeValue"):
            approved.append((matches, a.get("uploadedDate") or "", a["codeValue"]))
    if not approved:
        # Saying ITSAppUsesNonExemptEncryption without a code is refused (90592),
        # so leave the key out; the encryption job answers for the build instead.
        subprocess.run(["/usr/libexec/PlistBuddy", "-c", "Delete :ITSAppUsesNonExemptEncryption", plist], capture_output=True)
        print("No approved declaration with a code; the build goes up without the encryption keys.")
        return
    # Prefer a declaration with today's answers, then the newest.
    matches, _, code = max(approved)
    if not matches:
        print(f"::warning title=Export compliance::Using code {code} from a declaration whose answers differ from packaging/appstore/encryption.json")
    for key in ("ITSAppUsesNonExemptEncryption", "ITSEncryptionExportComplianceCode"):
        subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Delete :{key}", plist], capture_output=True)
    subprocess.run(["/usr/libexec/PlistBuddy", "-c", "Add :ITSAppUsesNonExemptEncryption bool true", plist], check=True)
    subprocess.run(["/usr/libexec/PlistBuddy", "-c", f"Add :ITSEncryptionExportComplianceCode string {code}", plist], check=True)
    print(f"Set ITSEncryptionExportComplianceCode to {code} in {plist}")


def main() -> None:
    if len(sys.argv) == 3 and sys.argv[1] == "--plist-code":
        plist_code(sys.argv[2])
        return
    for name in ("ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "ASC_API_KEY", "APPSTORE_VERSION"):
        if not os.environ.get(name):
            raise SystemExit(f"Set {name} to declare the app's encryption")
    version = os.environ["APPSTORE_VERSION"].removeprefix("app-").removeprefix("v").split("-")[0]
    number = os.environ.get("IOS_BUILD_NUMBER") or None
    minutes = int(os.environ.get("BUILD_WAIT_MINUTES") or "60")
    bundle_id = os.environ.get("APPSTORE_BUNDLE_ID") or "com.yeix.northernlights"

    token = jwt()
    app = meta_push.app_with_bundle_id(
        api(token, "GET", "/v1/apps?" + urllib.parse.urlencode({"filter[bundleId]": bundle_id})), bundle_id
    )
    build = submit.wait_for_build(app["id"], version, number, minutes)
    token = jwt()
    uses = (build.get("attributes") or {}).get("usesNonExemptEncryption")
    if uses is False:
        print("This build says it uses no non-exempt encryption; nothing to declare.")
        return
    if not needs_declaration(answers()):
        if uses is None:
            api(token, "PATCH", f"/v1/builds/{build['id']}", {
                "data": {"type": "builds", "id": build["id"], "attributes": {"usesNonExemptEncryption": False}}
            })
            print("Marked the build as exempt (standard algorithms, not in France); no declaration needed")
            return
        raise SystemExit(
            "This build says it uses non-exempt encryption, but encryption.json needs no declaration. "
            "Upload a new build, which package-ios.sh marks exempt."
        )
    if uses is None:
        # Uploaded without the Info.plist keys (no compliance code yet): answer
        # for the build here, as App Store Connect's own question would.
        api(token, "PATCH", f"/v1/builds/{build['id']}", {
            "data": {"type": "builds", "id": build["id"], "attributes": {"usesNonExemptEncryption": True}}
        })
        print("Marked the build as using non-exempt encryption")
    declaration = declaration_for(token, app["id"], answers())
    linked = (api(token, "GET", f"/v1/builds/{build['id']}/relationships/appEncryptionDeclaration") or {}).get("data")
    if linked and linked.get("id") == declaration:
        print("The build is already linked to it.")
        return
    api(token, "PATCH", f"/v1/builds/{build['id']}/relationships/appEncryptionDeclaration", {
        "data": {"type": "appEncryptionDeclarations", "id": declaration}
    })
    print(f"Linked build {version} ({build['attributes'].get('version')}) to the declaration")


if __name__ == "__main__":
    try:
        main()
    except AppleError as error:
        print(f"::error title=Encryption not declared::Apple refused: {error.body[:1500]}", file=sys.stderr)
        raise SystemExit(str(error))
