#!/usr/bin/env python3
"""Unit tests for the read-only telemetry agent's NVIDIA parsing."""
import importlib.util
import pathlib
import unittest
from unittest import mock


MODULE_PATH = pathlib.Path(__file__).with_name("rls-telemetry-agent.py")
SPEC = importlib.util.spec_from_file_location("rls_telemetry_agent", MODULE_PATH)
AGENT = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(AGENT)


class NvidiaParseTests(unittest.TestCase):
    def test_parses_utilization_and_vram(self):
        parsed = AGENT.Sampler._parse_nvidia_smi("7, 123, 4096\n")
        self.assertEqual(parsed, {"gpu": 7, "vram": "0/4 GB"})

    def test_rounds_used_vram_to_whole_gb(self):
        parsed = AGENT.Sampler._parse_nvidia_smi("63, 2600, 4096\n")
        self.assertEqual(parsed, {"gpu": 63, "vram": "3/4 GB"})

    def test_skips_malformed_lines(self):
        parsed = AGENT.Sampler._parse_nvidia_smi("bad line\n12, 512, 4096\n")
        self.assertEqual(parsed, {"gpu": 12, "vram": "0/4 GB"})

    def test_rejects_empty_and_zero_total(self):
        self.assertIsNone(AGENT.Sampler._parse_nvidia_smi(""))
        self.assertIsNone(AGENT.Sampler._parse_nvidia_smi("5, 100, 0\n"))

    def test_missing_nvidia_smi_falls_back_to_zero(self):
        with mock.patch.object(AGENT.shutil, "which", return_value=None):
            self.assertIsNone(AGENT.Sampler._nvidia_gpu())

    def test_failed_nvidia_smi_falls_back(self):
        result = mock.Mock(returncode=1, stdout="", stderr="no driver")
        with mock.patch.object(AGENT.shutil, "which", return_value="/usr/bin/nvidia-smi"), \
                mock.patch.object(AGENT.subprocess, "run", return_value=result):
            self.assertIsNone(AGENT.Sampler._nvidia_gpu())

    def test_timeout_falls_back(self):
        with mock.patch.object(AGENT.shutil, "which", return_value="/usr/bin/nvidia-smi"), \
                mock.patch.object(AGENT.subprocess, "run",
                                  side_effect=AGENT.subprocess.TimeoutExpired("nvidia-smi", 2)):
            self.assertIsNone(AGENT.Sampler._nvidia_gpu())


if __name__ == "__main__":
    unittest.main()
