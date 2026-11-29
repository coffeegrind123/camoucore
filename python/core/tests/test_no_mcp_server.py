"""
This fork ships no MCP server: upstream's `camoucore/mcp` (an MCP server that
lets an agent drive a launcher's browser, run as `<launcher> mcp`) was removed
with its SDK, @modelcontextprotocol/sdk, and the dependencies that came with it.

These checks scan both packages' sources, the npm manifest and the lockfile, so
a sync from upstream that brings any of it back fails here instead of shipping.
"""

import json
import re
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[3]
NPM = ROOT / 'typescript'
# Every part's sources in both packages: python/<part>/src, typescript/<part>/src.
SOURCES = sorted([*(ROOT / 'python').glob('*/src'), *NPM.glob('*/src')])
TEXT_SUFFIXES = {'.py', '.ts', '.js', '.mjs', '.json', '.yml', '.yaml'}
DEPENDENCY_FIELDS = ('dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies')

# The SDK by name, and a CLI branch or import that dispatches to the server:
# `argv[2] === "mcp"`, `case 'mcp':`, `import("../../core/src/mcp/cli.js")`.
FORBIDDEN = re.compile(r'modelcontextprotocol|["\']mcp["\']|[/.]mcp/', re.I)


def source_files():
    for base in SOURCES:
        yield from (p for p in base.rglob('*') if p.is_file() and p.suffix in TEXT_SUFFIXES)


def package_json():
    return json.loads((NPM / 'package.json').read_text(encoding='utf-8'))


def test_the_scanned_trees_are_found():
    # A negative scan is only as good as its control: the trees must exist and
    # hold the launchers' CLIs, and the manifest must hold their exports.
    parts = {(base.parent.parent.name, base.parent.name) for base in SOURCES}
    assert {(package, part) for package in ('python', 'typescript') for part in ('core', 'camoufox', 'camouwolf')} <= parts
    files = list(source_files())
    assert any(p.name == '__main__.py' for p in files)
    assert sum(p.name == 'cli.ts' for p in files) >= 2
    pkg = package_json()
    assert './camoufox' in pkg['exports']
    assert 'commander' in pkg['dependencies']
    assert 'commander@' in (ROOT / 'pnpm-lock.yaml').read_text(encoding='utf-8')


def test_no_mcp_directory_or_module():
    found = [str(p.relative_to(ROOT)) for base in SOURCES for p in base.rglob('*') if 'mcp' in p.name.lower()]
    assert found == []


def test_no_mcp_export_or_script():
    pkg = package_json()
    assert [key for key in pkg['exports'] if 'mcp' in key.lower()] == []
    assert [key for key in pkg.get('scripts', {}) if 'mcp' in key.lower()] == []


def test_no_mcp_sdk_dependency():
    pkg = package_json()
    found = [
        f'{field}: {name}'
        for field in DEPENDENCY_FIELDS
        for name in pkg.get(field, {})
        if name.startswith('@modelcontextprotocol/')
    ]
    assert found == []


def test_the_lockfile_has_no_mcp_sdk():
    assert '@modelcontextprotocol/' not in (ROOT / 'pnpm-lock.yaml').read_text(encoding='utf-8')


@pytest.mark.parametrize('path', list(source_files()), ids=lambda p: str(p.relative_to(ROOT)))
def test_no_source_serves_mcp(path):
    hits = [
        f'{n}: {line.strip()}'
        for n, line in enumerate(path.read_text(encoding='utf-8', errors='replace').splitlines(), 1)
        if FORBIDDEN.search(line)
    ]
    assert hits == []
