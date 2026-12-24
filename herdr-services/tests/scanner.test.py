#!/usr/bin/env python3
"""Unit tests for services scanner.py logic."""

import os
import signal
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

# Add mod dir to path
MOD_DIR = Path(__file__).resolve().parent.parent / "mods" / "services-inspector"
sys.path.insert(0, str(MOD_DIR))

import scanner


class TestScanner(unittest.TestCase):
    def test_dev_port_detection(self):
        self.assertTrue(scanner.is_dev_port(3000, "node"))
        self.assertTrue(scanner.is_dev_port(5173, "vite"))
        self.assertTrue(scanner.is_dev_port(8000, "uvicorn"))
        self.assertTrue(scanner.is_dev_port(5432, "postgres"))
        self.assertTrue(scanner.is_dev_port(6379, "redis-server"))
        # Protected / system apps should not be dev
        self.assertFalse(scanner.is_dev_port(5000, "ControlCenter"))
        self.assertFalse(scanner.is_dev_port(7000, "ControlCe"))
        self.assertFalse(scanner.is_dev_port(59097, "rapportd"))
        # Desktop app IPC should NOT be dev port
        self.assertFalse(scanner.is_dev_port(44438, "zed"))
        self.assertFalse(scanner.is_dev_port(49310, "LINE"))

    def test_ipc_and_web_detection(self):
        # IPC detection
        self.assertIsNotNone(scanner.get_ipc_info("zed"))
        self.assertIsNotNone(scanner.get_ipc_info("LINE"))
        self.assertIsNotNone(scanner.get_ipc_info("figma_age"))
        self.assertIsNotNone(scanner.get_ipc_info("agy"))
        self.assertIsNone(scanner.get_ipc_info("vite"))

        # Web vs non-web port detection
        self.assertTrue(scanner.is_http_web_port(5173, "vite"))
        self.assertTrue(scanner.is_http_web_port(3000, "node", "next-server"))
        self.assertFalse(scanner.is_http_web_port(44438, "zed"))
        self.assertFalse(scanner.is_http_web_port(49310, "LINE"))
        self.assertFalse(scanner.is_http_web_port(5432, "postgres"))
        self.assertFalse(scanner.is_http_web_port(6379, "redis-server"))

    def test_protected_process_detection(self):
        self.assertTrue(scanner.is_protected_process(1, "launchd", "root"))
        self.assertTrue(scanner.is_protected_process(709, "ControlCenter", "dev"))
        self.assertTrue(scanner.is_protected_process(709, "ControlCe", "dev"))
        self.assertTrue(scanner.is_protected_process(778, "rapportd", "dev"))
        self.assertTrue(scanner.is_protected_process(50, "any", "root"))
        # Dev process should NOT be protected
        self.assertFalse(scanner.is_protected_process(65604, "node", "dev"))
        self.assertFalse(scanner.is_protected_process(12345, "vite", "dev"))

    def test_kill_pid_safety(self):
        # PID <= 100 should be rejected
        res_system = scanner.kill_pid(1)
        self.assertFalse(res_system["ok"])
        self.assertIn("system or self", res_system["error"])

        # Current PID should be rejected
        res_self = scanner.kill_pid(os.getpid())
        self.assertFalse(res_self["ok"])
        self.assertIn("system or self", res_self["error"])

        # Non-existent high PID
        res_nonexist = scanner.kill_pid(99999999)
        self.assertFalse(res_nonexist["ok"])
        self.assertIn("does not exist", res_nonexist["error"])

    def start(self, script):
        proc = subprocess.Popen(["sh", "-c", f"{script}; echo ready; while :; do sleep 0.1; done"], stdout=subprocess.PIPE)
        self.addCleanup(proc.stdout.close)
        self.addCleanup(proc.wait)
        self.addCleanup(proc.kill)
        proc.stdout.readline()
        return proc

    def test_kill_reports_whether_the_process_exited(self):
        cooperative = self.start(":")
        self.assertEqual(scanner.kill_pid(cooperative.pid, 15).get("exited"), True)

        stubborn = self.start("trap '' TERM")
        self.assertEqual(scanner.kill_pid(stubborn.pid, 15).get("exited"), False)
        self.assertIsNone(stubborn.poll())
        self.assertEqual(scanner.kill_pid(stubborn.pid, 9).get("exited"), True)
        self.assertEqual(stubborn.wait(), -signal.SIGKILL)

    def test_kill_refuses_a_protected_process(self):
        proc = self.start(":")
        with mock.patch.object(scanner, "PROTECTED_PROCESSES", {"echo ready"}):
            res = scanner.kill_pid(proc.pid, 9)
        self.assertFalse(res["ok"])
        self.assertIn("protected", res["error"])
        self.assertIsNone(proc.poll())

    def test_scan_ports_structure(self):
        ports = scanner.scan_ports()
        self.assertIsInstance(ports, list)
        for p in ports:
            self.assertIn("port", p)
            self.assertIn("pid", p)
            self.assertIn("name", p)
            self.assertIn("isDev", p)
            self.assertIn("isProtected", p)
            self.assertIsInstance(p["port"], int)
            self.assertIsInstance(p["pid"], int)

    def test_scan_docker_structure(self):
        docker = scanner.scan_docker()
        self.assertIsInstance(docker, dict)
        self.assertIn("installed", docker)
        self.assertIn("running", docker)
        self.assertIn("containers", docker)
        self.assertIsInstance(docker["containers"], list)


if __name__ == "__main__":
    unittest.main()
