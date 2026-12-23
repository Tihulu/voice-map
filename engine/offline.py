"""Restrict native libraries and all child processes before decoding user audio."""

import ctypes
import errno
import os
import socket
import sys

MAC_PROFILE = '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote unix-socket (path-regex #"^/")))'


def linux_filter():
    # Keep Unix-domain IPC for multiprocessing, device drivers and local audio.
    sec = ctypes.CDLL("libseccomp.so.2")
    sec.seccomp_init.argtypes = [ctypes.c_uint32]
    sec.seccomp_init.restype = ctypes.c_void_p
    sec.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    sec.seccomp_syscall_resolve_name.restype = ctypes.c_int

    class Arg(ctypes.Structure):
        _fields_ = [
            ("arg", ctypes.c_uint),
            ("op", ctypes.c_uint),
            ("a", ctypes.c_uint64),
            ("b", ctypes.c_uint64),
        ]

    sec.seccomp_rule_add_array.argtypes = [
        ctypes.c_void_p,
        ctypes.c_uint32,
        ctypes.c_int,
        ctypes.c_uint,
        ctypes.POINTER(Arg),
    ]
    sec.seccomp_load.argtypes = [ctypes.c_void_p]
    sec.seccomp_release.argtypes = [ctypes.c_void_p]
    ctx = sec.seccomp_init(0x7FFF0000)  # SCMP_ACT_ALLOW
    if not ctx:
        raise RuntimeError("Could not initialize the local audio sandbox.")
    try:
        nr = sec.seccomp_syscall_resolve_name(b"socket")
        for family in (
            socket.AF_INET,
            socket.AF_INET6,
            getattr(socket, "AF_PACKET", 17),
        ):
            cond = Arg(0, 4, int(family), 0)  # SCMP_CMP_EQ
            if (
                sec.seccomp_rule_add_array(
                    ctx, 0x00050000 | errno.EPERM, nr, 1, ctypes.byref(cond)
                )
                != 0
            ):
                raise RuntimeError("Could not isolate the audio worker from the network.")
        if sec.seccomp_load(ctx) != 0:
            raise RuntimeError("Could not load the audio worker network filter.")
    finally:
        sec.seccomp_release(ctx)


def run():
    program = sys.argv[1:]
    if not program:
        raise ValueError("A local executable is required.")
    os.environ.update(
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        HF_HUB_DISABLE_TELEMETRY="1",
        DO_NOT_TRACK="1",
    )
    if sys.platform == "darwin":
        tool = "/usr/bin/sandbox-exec"
        os.execv(tool, [tool, "-p", MAC_PROFILE, *program])
    elif sys.platform.startswith("linux"):
        linux_filter()
        os.execv(program[0], program)
    raise RuntimeError("Local audio workers are unsupported on this platform.")


if __name__ == "__main__":
    run()
