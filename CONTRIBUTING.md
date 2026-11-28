# Contributing to camoucore (camoufox-free)

Thanks for your interest in contributing.

| Contribution | How |
|---|---|
| Bug report | Open a pull request with steps to reproduce, expected behaviour and actual behaviour. |
| Detection report | Open a pull request with the launch options, the browser release, a minimal reproduction and the observed result. |
| Feature request | Open a pull request describing the use case. |
| Code or docs | Fork, branch, and open a pull request; its body is the tracking record. |

GitHub issues are disabled in this fork. Keep the reproduction and rationale in
the pull request body. A bug in what the browser itself reports, renders or
leaks belongs in [camoufox-free](https://github.com/coffeegrind123/camoufox-free).

## Setup

Python 3.11 or newer, Node 22.15 or newer, pnpm 10 (`corepack enable`). The
commands are in [`README.md`](README.md#development). No browser build is
needed: point `CAMOUFOX_EXECUTABLE_PATH` at a camoufox-free release.

## Pull request rules

The engineering rules in [`AGENTS.md`](AGENTS.md) apply to every change,
whether a person or an agent wrote it: less code, no band-aids, no flakes, the
Python and TypeScript twins in the same change, and docs that ship with the
code.

1. Each pull request is self-contained: reproduction, rationale and verification.
2. Follow the pull request template.
3. Keep commits focused: one logical change per commit.
4. Describe what you changed and why.
5. Every CI job must pass.
6. A fork-only behaviour is listed in `README.md` ("What this fork adds") in
   the same pull request.

## Testing

**CI runs everything on every pull request.**
[`.github/workflows/tests.yml`](.github/workflows/tests.yml) runs the static
checks, every Python and TypeScript suite (core, each launcher, the MCP
server), the install script, and each launcher against its newest browser
release.

While you work, run the suite that covers your change (one suite per run;
[`AGENTS.md`](AGENTS.md#tests) says why), and every suite when you touch the
core:

| You changed | Run |
|---|---|
| `python/camoucore/src/camoucore/<launcher>/` | `pytest tests/<launcher>` |
| the core (`python/camoucore/src/camoucore/*.py`) | `pytest tests/core`, then every launcher's suite |
| `typescript/camoucore/src/` | `pnpm test:<suite>` and `pnpm check` |
