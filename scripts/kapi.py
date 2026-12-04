"""Layer-gate helper for the multi-agent kit (plan/KATMAN-PLANI.md `kapi` commands).

The kit runs each gate in a throwaway git worktree. There, the Foundry submodules under contracts/lib are empty and
forge may not be on PATH (Windows). This script fixes both, then runs forge inside contracts/:

    python scripts/kapi.py test --match-path "test/proofvault/K0_*"

- contracts/lib: copied from the main checkout (the worktree that owns the shared .git dir) when missing.
- forge: taken from PATH, else from ~/.foundry/bin.
- `test` / `script`: a full `forge build` runs first (deployCode artifacts nothing imports).
Exit code is forge's.
"""
import shutil
import subprocess
import sys
from pathlib import Path


def git(*args: str) -> str:
    return subprocess.run(["git", *args], capture_output=True, text=True, check=True).stdout.strip()


def main() -> int:
    root = Path(git("rev-parse", "--show-toplevel"))
    contracts = root / "contracts"
    lib = contracts / "lib"
    if not (lib / "forge-std" / "src").is_dir():
        common = Path(git("rev-parse", "--path-format=absolute", "--git-common-dir"))
        source = common.parent / "contracts" / "lib"
        if not (source / "forge-std" / "src").is_dir():
            print(f"kapi: contracts/lib missing here and in {source}", file=sys.stderr)
            return 2
        shutil.copytree(source, lib, dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns(".git", "out", "cache"))
    forge = shutil.which("forge") or str(Path.home() / ".foundry" / "bin" / ("forge.exe" if sys.platform == "win32" else "forge"))
    # `forge test` compiles only what the selected tests import. Tests that load Morpho with deployCode("Morpho.sol:Morpho")
    # need the artifact from src/external/MorphoBuild.sol, which nothing imports, so build everything first.
    if sys.argv[1:2] in (["test"], ["script"]):
        built = subprocess.run([forge, "build"], cwd=contracts).returncode
        if built != 0:
            return built
    return subprocess.run([forge, *sys.argv[1:]], cwd=contracts).returncode


if __name__ == "__main__":
    sys.exit(main())
