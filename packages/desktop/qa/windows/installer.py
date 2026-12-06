"""Exercise the release NSIS installer on a disposable GitHub Windows runner."""

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

if sys.platform != "win32" or os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
    sys.exit("Requires a GitHub-hosted Windows runner (uses the real install registry and profile).")

user32 = ctypes.WinDLL("user32", use_last_error=True)
callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
BOOL, DWORD, HWND, LPARAM, UINT, WPARAM = (
    wintypes.BOOL, wintypes.DWORD, wintypes.HWND, wintypes.LPARAM,
    wintypes.UINT, wintypes.WPARAM,
)


def win32(name, restype, *argtypes):
    function = getattr(user32, name)
    function.restype = restype
    function.argtypes = argtypes
    return function


enum_windows = win32("EnumWindows", BOOL, callback_type, LPARAM)
enum_children = win32("EnumChildWindows", BOOL, HWND, callback_type, LPARAM)
window_pid = win32("GetWindowThreadProcessId", DWORD, HWND, ctypes.POINTER(DWORD))
window_class = win32("GetClassNameW", ctypes.c_int, HWND, wintypes.LPWSTR, ctypes.c_int)
visible = win32("IsWindowVisible", BOOL, HWND)
enabled = win32("IsWindowEnabled", BOOL, HWND)
dlg_item = win32("GetDlgItem", HWND, HWND, ctypes.c_int)
window_long = win32("GetWindowLongW", ctypes.c_long, HWND, ctypes.c_int)
post_message = win32("PostMessageW", BOOL, HWND, UINT, WPARAM, LPARAM)
send_timeout = win32(
    "SendMessageTimeoutW", LPARAM, HWND, UINT, WPARAM, LPARAM, UINT, UINT,
    ctypes.POINTER(LPARAM),
)

IDOK = 1
WM_COMMAND = 0x0111
CB_GETCOUNT = 0x0146
CB_GETLBTEXT = 0x0148
CB_GETLBTEXTLEN = 0x0149
CB_SETCURSEL = 0x014E
BM_SETCHECK = 0x00F1
GWL_STYLE = -16
BS_TYPEMASK = 0x0F
CHECKBOX_TYPES = (2, 3)  # BS_CHECKBOX, BS_AUTOCHECKBOX
INSTALL_TIMEOUT = 120


def windows(enumerate_windows, *args):
    handles = []

    @callback_type
    def collect(handle, _):
        handles.append(handle)
        return True

    enumerate_windows(*args, collect, 0)
    return handles


def class_name(window):
    name = ctypes.create_unicode_buffer(256)
    window_class(window, name, len(name))
    return name.value


def message(window, code, wparam=0, lparam=0):
    result = LPARAM()
    # SMTO_BLOCK | SMTO_ABORTIFHUNG
    if not send_timeout(window, code, wparam, lparam, 3, 2000, ctypes.byref(result)):
        raise ctypes.WinError(ctypes.get_last_error())
    return result.value


def wizard_step(process, description, control_matches):
    # Scope native controls to this installer PID. No input focus, desktop
    # resolution, localized button captions or arbitrary sleeps are required.
    deadline = time.monotonic() + INSTALL_TIMEOUT
    while time.monotonic() < deadline:
        if (code := process.poll()) is not None:
            raise RuntimeError(f"Installer exited with {code} before {description}")
        for dialog in windows(enum_windows):
            owner = DWORD()
            window_pid(dialog, ctypes.byref(owner))
            if owner.value != process.pid or not visible(dialog) or not enabled(dialog):
                continue
            if class_name(dialog) != "#32770":
                continue
            button = dlg_item(dialog, IDOK)
            if not button or not visible(button) or not enabled(button):
                continue
            for control in windows(enum_children, dialog):
                if visible(control) and enabled(control) and control_matches(control):
                    return dialog, button, control
        time.sleep(0.1)
    raise TimeoutError(f"Timed out waiting for NSIS {description} (PID {process.pid})")


def click_next(dialog, button):
    # The notification sent by the dialog's IDOK button (BN_CLICKED = 0).
    if not post_message(dialog, WM_COMMAND, IDOK, button):
        raise ctypes.WinError(ctypes.get_last_error())


def select_language(combo, language_name):
    entries = []
    for index in range(message(combo, CB_GETCOUNT)):
        text = ctypes.create_unicode_buffer(message(combo, CB_GETLBTEXTLEN, index) + 1)
        message(combo, CB_GETLBTEXT, index, ctypes.addressof(text))
        entries.append(text.value)
    if language_name not in entries:
        raise RuntimeError(f"NSIS language {language_name!r} missing from {entries!r}")
    index = entries.index(language_name)
    if message(combo, CB_SETCURSEL, index) != index:
        raise RuntimeError(f"Could not select NSIS language {language_name!r}")


def install_interactively(setup, install_dir, language_name):
    # /D must be the final argument, unquoted even if the path contains spaces.
    command = subprocess.list2cmdline([str(setup), "--currentuser", "--no-desktop-shortcut"])
    command += f" /D={install_dir}"
    with subprocess.Popen(command, executable=setup) as process:
        try:
            dialog, button, combo = wizard_step(
                process, "language selector", lambda window: class_name(window) == "ComboBox"
            )
            select_language(combo, language_name)
            click_next(dialog, button)

            dialog, button, _ = wizard_step(
                process, "destination page", lambda window: class_name(window) == "Edit"
            )
            click_next(dialog, button)

            dialog, button, run_checkbox = wizard_step(
                process, "finish page",
                lambda window: class_name(window) == "Button"
                and (window_long(window, GWL_STYLE) & BS_TYPEMASK) in CHECKBOX_TYPES,
            )
            # Launch explicitly under Playwright after the installer has exited.
            message(run_checkbox, BM_SETCHECK)
            click_next(dialog, button)
            if (code := process.wait(timeout=INSTALL_TIMEOUT)) != 0:
                raise subprocess.CalledProcessError(code, command)
        finally:
            if process.poll() is None:
                process.kill()


def launch_app(exe, language, profile=None):
    script = Path(__file__).with_name("firstLaunch.ts")
    command = ["node", "--import", "tsx", str(script), str(exe), language]
    if profile is not None:
        command.append(str(profile))
    subprocess.run(command, check=True, timeout=INSTALL_TIMEOUT)


def main():
    default_profile = Path(os.environ["APPDATA"]) / "gladlog"
    if default_profile.exists():
        raise RuntimeError(f"Expected an unused gladlog profile at {default_profile}")
    default_settings = default_profile / "settings.json"

    desktop_dir = Path(__file__).resolve().parents[2]
    installers = sorted((desktop_dir / "dist-app").glob("*.Setup.*.exe"))
    if len(installers) != 1:
        raise RuntimeError(f"Expected one packaged NSIS installer, found {installers!r}")
    setup = installers[0]
    with tempfile.TemporaryDirectory(prefix="gladlog-nsis-", dir=os.environ["RUNNER_TEMP"]) as temp:
        work_dir = Path(temp)
        install_dir = work_dir / "gladlog"
        marker = install_dir / "installer-language.txt"
        exe = install_dir / "gladlog.exe"

        for code, label in (("zh", "中文(简体)"), ("en", "English")):
            print(f"Selecting {label} in the packaged installer", flush=True)
            install_interactively(setup, install_dir, label)
            actual = marker.read_text(encoding="utf-8-sig").strip() if marker.is_file() else None
            if actual != code:
                raise RuntimeError(f"Installer selection {label!r} wrote {actual!r}, expected {code!r}")
            profile = work_dir / "profile-en" if code == "en" else None
            launch_app(exe, code, profile=profile)
            print(f"Installer marker and first launch passed for {code}", flush=True)

        launch_app(exe, "zh")
        print("English reinstall kept the existing zh preference on launch", flush=True)

        # Same artifact and install registry, with the flags electron-updater
        # uses for an unattended update. The previous install left an en marker.
        saved_settings = default_settings.read_bytes()
        print("Reinstalling with --updated /S", flush=True)
        subprocess.run([str(setup), "--updated", "/S"], check=True, timeout=INSTALL_TIMEOUT)
        if marker.exists():
            raise RuntimeError(f"Silent reinstall left a language marker at {marker}")
        if not default_settings.is_file() or default_settings.read_bytes() != saved_settings:
            raise RuntimeError(f"Silent reinstall changed or removed {default_settings}")
        launch_app(exe, "zh")
        print("Silent reinstall wrote no marker and kept the existing zh preference on launch", flush=True)


if __name__ == "__main__":
    main()
