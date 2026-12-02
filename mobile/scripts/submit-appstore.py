#!/usr/bin/env python3
"""Submit an uploaded iPhone build for App Review.

After ios-appstore.yml uploads a build and pushes the listing, this waits
for Apple to process the build, selects it for the App Store version, sets
how the version is released once approved, and submits the version for
review. The App release workflow runs it for stable releases.

Uses the App Store Connect API key:
  ASC_API_KEY_ID, ASC_API_ISSUER_ID, ASC_API_KEY (path to the .p8)

  APPSTORE_VERSION       the version to submit, such as 1.2.0 (required)
  IOS_BUILD_NUMBER       the build to submit; the newest build of the
                         version when empty
  APPSTORE_RELEASE_TYPE  AFTER_APPROVAL (default): live as soon as Apple
                         approves it; MANUAL: wait for a press of Release in
                         App Store Connect
  APPSTORE_BUNDLE_ID     defaults to com.yeix.northernlights
  BUILD_WAIT_MINUTES     how long to wait for processing (default 60)

A version already with Apple or live is left alone, so running it twice is
harmless. Apple's answer is printed when it refuses the submission, such as
for a missing App Privacy answer or age rating on the app's first version.
"""

from __future__ import annotations

import importlib.util
import os
import sys
import time
import urllib.parse
from pathlib import Path

HERE = Path(__file__).resolve().parent


def load(name: str, file: str):
    spec = importlib.util.spec_from_file_location(name, HERE / file)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


asc = load("asc", "asc.py")
meta_push = load("push_appstore_metadata", "push-appstore-metadata.py")
api, AppleError, jwt = asc.api, asc.AppleError, asc.jwt

RELEASE_TYPES = {"AFTER_APPROVAL", "MANUAL"}
LIVE_STATES = {"READY_FOR_SALE", "READY_FOR_DISTRIBUTION"}
# Review submissions that are still being put together and can take the version.
OPEN_SUBMISSION_STATES = "READY_FOR_REVIEW"


def wait_for_build(app_id: str, version: str, number: str | None, minutes: int) -> dict:
    """The processed build, once Apple has finished with it."""
    params = {
        "filter[app]": app_id,
        "filter[preReleaseVersion.version]": version,
        "filter[preReleaseVersion.platform]": "IOS",
        "filter[expired]": "false",
        "sort": "-uploadedDate",
        "limit": "1",
    }
    if number:
        params["filter[version]"] = number
    query = urllib.parse.urlencode(params)
    which = f"{version} ({number})" if number else version
    deadline = time.monotonic() + minutes * 60
    while True:
        # A fresh token each time: they last 15 minutes and processing can take longer.
        build = meta_push.first_data(api(jwt(), "GET", f"/v1/builds?{query}"))
        state = ((build or {}).get("attributes") or {}).get("processingState")
        if state == "VALID":
            print(f"Build {which} is processed")
            return build
        if state in ("FAILED", "INVALID"):
            raise SystemExit(f"Apple couldn't process build {which} ({state}); check the email Apple sent about it.")
        if time.monotonic() > deadline:
            raise SystemExit(
                f"Build {which} wasn't processed within {minutes} minutes ({state or 'not listed yet'}). "
                "Run the iPhone App Store workflow's submit again later, or submit it in App Store Connect."
            )
        print(f"Waiting for Apple to process build {which} ({state or 'not listed yet'})...")
        time.sleep(60)


def open_submission(token: str, app_id: str) -> dict:
    """The app's review submission being put together, or a new one."""
    query = urllib.parse.urlencode({
        "filter[app]": app_id,
        "filter[platform]": "IOS",
        "filter[state]": OPEN_SUBMISSION_STATES,
        "limit": "1",
    })
    existing = meta_push.first_data(api(token, "GET", f"/v1/reviewSubmissions?{query}"))
    if existing:
        print(f"Using the open review submission {existing['id']}")
        return existing
    created = api(token, "POST", "/v1/reviewSubmissions", {
        "data": {
            "type": "reviewSubmissions",
            "attributes": {"platform": "IOS"},
            "relationships": {"app": {"data": {"type": "apps", "id": app_id}}},
        }
    })["data"]
    print(f"Created review submission {created['id']}")
    return created


def add_version(token: str, submission_id: str, version_id: str) -> None:
    items = api(token, "GET", f"/v1/reviewSubmissions/{submission_id}/items?include=appStoreVersion").get("data") or []
    for item in items:
        linked = ((item.get("relationships") or {}).get("appStoreVersion") or {}).get("data") or {}
        if linked.get("id") == version_id:
            return
    api(token, "POST", "/v1/reviewSubmissionItems", {
        "data": {
            "type": "reviewSubmissionItems",
            "relationships": {
                "reviewSubmission": {"data": {"type": "reviewSubmissions", "id": submission_id}},
                "appStoreVersion": {"data": {"type": "appStoreVersions", "id": version_id}},
            },
        }
    })


def main() -> None:
    for name in ("ASC_API_KEY_ID", "ASC_API_ISSUER_ID", "ASC_API_KEY", "APPSTORE_VERSION"):
        if not os.environ.get(name):
            raise SystemExit(f"Set {name} to submit for App Review")
    wanted = os.environ["APPSTORE_VERSION"].removeprefix("app-").removeprefix("v").split("-")[0]
    number = os.environ.get("IOS_BUILD_NUMBER") or None
    release_type = (os.environ.get("APPSTORE_RELEASE_TYPE") or "AFTER_APPROVAL").upper()
    if release_type not in RELEASE_TYPES:
        raise SystemExit(f"APPSTORE_RELEASE_TYPE must be one of {', '.join(sorted(RELEASE_TYPES))}, not {release_type}")
    minutes = int(os.environ.get("BUILD_WAIT_MINUTES") or "60")
    bundle_id = os.environ.get("APPSTORE_BUNDLE_ID") or "com.yeix.northernlights"

    token = jwt()
    app = meta_push.app_with_bundle_id(
        api(token, "GET", "/v1/apps?" + urllib.parse.urlencode({"filter[bundleId]": bundle_id})), bundle_id
    )
    app_id = app["id"]
    print(f"App Store Connect app {app_id} ({bundle_id})")

    version = meta_push.version_for(token, app_id, wanted)
    if version is None:
        raise SystemExit(f"{wanted} can't be submitted while another version is with Apple.")
    state = meta_push.state_of(version)
    if state in meta_push.SUBMITTED_STATES or state in LIVE_STATES:
        print(f"{wanted} is already {state}; nothing to submit.")
        return
    version_id = version["id"]

    build = wait_for_build(app_id, wanted, number, minutes)
    token = jwt()
    current = (api(token, "GET", f"/v1/appStoreVersions/{version_id}/build") or {}).get("data")
    if not current or current.get("id") != build["id"]:
        api(token, "PATCH", f"/v1/appStoreVersions/{version_id}/relationships/build", {"data": {"type": "builds", "id": build["id"]}})
    print(f"Selected build {wanted} ({build['attributes'].get('version')})")

    api(token, "PATCH", f"/v1/appStoreVersions/{version_id}", {
        "data": {"type": "appStoreVersions", "id": version_id, "attributes": {"releaseType": release_type}}
    })
    print(f"Release once approved: {'automatically' if release_type == 'AFTER_APPROVAL' else 'by hand in App Store Connect'}")

    submission = open_submission(token, app_id)
    add_version(token, submission["id"], version_id)
    api(token, "PATCH", f"/v1/reviewSubmissions/{submission['id']}", {
        "data": {"type": "reviewSubmissions", "id": submission["id"], "attributes": {"submitted": True}}
    })
    print(f"Submitted {wanted} for App Review")


if __name__ == "__main__":
    try:
        main()
    except AppleError as error:
        print(f"::error title=Not submitted::Apple refused: {error.body[:1500]}", file=sys.stderr)
        raise SystemExit(str(error))
