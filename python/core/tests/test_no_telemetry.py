"""
This fork sends no telemetry: upstream's anti-bot outcome reporter
(camoucore.telemetry, its per-launcher hooks, antibot-rules.json and the
api.camoufox.com endpoint) was removed outright, in Python and TypeScript.

These checks scan both packages' sources, so a sync from upstream that brings
any of it back fails here instead of shipping. The `telemetry` launch option
and defaults-file key stay accepted and ignored (settings.RETIRED), so code
written to turn it off keeps working.
"""

import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
# Every part's sources in both packages: python/<part>/src, typescript/<part>/src.
SOURCES = sorted([*(ROOT / 'python').glob('*/src'), *(ROOT / 'typescript').glob('*/src')])
TEXT_SUFFIXES = {'.py', '.ts', '.js', '.json', '.yml', '.yaml'}

# Anything that reports outward: the endpoint, the reporter's names, its rules.
# The env-var names are case-sensitive, so a retired `telemetry: _telemetry`
# parameter does not match them.
FORBIDDEN = re.compile(
    r'(?i:api\.camoufox\.com|antibot|telemetry_enabled|telemetryEnabled|start_telemetry|startTelemetry'
    r'|class Telemetry|camoucore\.telemetry|/telemetry\.js)|[A-Z]+_TELEMETRY\b|DO_NOT_TRACK'
)


def source_files():
    for base in SOURCES:
        yield from (p for p in base.rglob('*') if p.is_file() and p.suffix in TEXT_SUFFIXES)


def test_the_source_trees_are_found():
    # A negative scan is only as good as its control: the trees must exist and hold code.
    parts = {(base.parent.parent.name, base.parent.name) for base in SOURCES}
    assert {(package, part) for package in ('python', 'typescript') for part in ('core', 'camoufox', 'camouwolf')} <= parts
    files = list(source_files())
    assert any(p.name == 'settings.py' for p in files)
    assert any(p.name == 'settings.ts' for p in files)


def test_no_telemetry_module_or_rules_file():
    found = [str(p.relative_to(ROOT)) for p in source_files() if re.search(r'telemetry|antibot', p.name, re.I)]
    assert found == []


@pytest.mark.parametrize('path', list(source_files()), ids=lambda p: str(p.relative_to(ROOT)))
def test_no_source_reports_outward(path):
    hits = [
        f'{n}: {line.strip()}'
        for n, line in enumerate(path.read_text(encoding='utf-8', errors='replace').splitlines(), 1)
        if FORBIDDEN.search(line)
    ]
    assert hits == []
