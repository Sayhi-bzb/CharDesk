import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tarfile

PIN = "e974aad3b1a8f144273e882c614aefe69eaef615"
TARGET = "wasm32-unknown-unknown"
HERE = Path(__file__).resolve().parent
WORK = HERE.parents[2] / ".tmp" / "codex-layout"
PACKAGE = HERE.parent


def build(upstream):
    WORK.mkdir(parents=True, exist_ok=True)
    workspace = WORK / "crate"
    workspace.mkdir(exist_ok=True)
    files = (HERE / "upstream-files.txt").read_text().splitlines()
    mermaid = [
        "draw.rs", "lib.rs", "output.rs", "parse.rs", "relations.rs",
        "sequence.rs", "state.rs", "syntax.rs",
    ]
    paths = [
        *("codex-rs/" + file for file in files),
        *("codex-rs/mermaid/src/" + file for file in mermaid),
        "codex-rs/tui/assets/themes", "codex-rs/utils/string/src/lib.rs",
        "LICENSE", "NOTICE",
    ]
    archive = subprocess.check_output(["git", "-C", upstream, "archive", PIN, "--", *paths])
    tar_path = WORK / "upstream.tar"
    tar_path.write_bytes(archive)
    with tarfile.open(tar_path) as archive:
        archive.extractall(WORK)
    rust = WORK / "codex-rs"
    shutil.copytree(rust / "tui/src", workspace / "src", dirs_exist_ok=True)
    shutil.copytree(rust / "tui/assets", workspace / "assets", dirs_exist_ok=True)
    shutil.copytree(rust / "mermaid/src", workspace / "mermaid/src", dirs_exist_ok=True)
    for source, destination in {
        "bridge.rs": "src/lib.rs",
        "Cargo.toml": "Cargo.toml",
        "Cargo.lock": "Cargo.lock",
        "mermaid.Cargo.toml": "mermaid/Cargo.toml",
    }.items():
        shutil.copyfile(HERE / source, workspace / destination)
    helpers = (rust / "utils/string/src/lib.rs").read_text()
    start = helpers.index("pub fn normalize_markdown_hash_location_suffix")
    end = helpers.index("#[cfg(test)]", start)
    (workspace / "src/path_label.rs").write_text(helpers[start:end])
    with (HERE / "upstream.patch").open("rb") as patch:
        subprocess.run(["patch", "-p1", "--batch"], cwd=workspace, stdin=patch, check=True)
    env = dict(os.environ, CARGO_TARGET_DIR=str(WORK / "target"))
    if sys.platform == "darwin":
        sysroot = subprocess.check_output(["rustc", "--print", "sysroot"], text=True).strip()
        lib = str(Path(sysroot) / "lib")
        env["DYLD_LIBRARY_PATH"] = ":".join(filter(None, [lib, env.get("DYLD_LIBRARY_PATH")]))
    subprocess.run(["cargo", "build", "--locked", "--release", "--target", TARGET],
                   cwd=workspace, env=env, check=True)
    artifact = WORK / "target" / TARGET / "release" / "chardesk_codex_layout.wasm"
    shutil.copyfile(artifact, PACKAGE / "src/codex-layout.wasm")
    metadata = json.loads(subprocess.check_output(
        ["cargo", "metadata", "--locked", "--filter-platform", TARGET, "--format-version", "1"],
        cwd=workspace, env=env, text=True,
    ))
    notices = [(WORK / name).read_text().strip() for name in ("LICENSE", "NOTICE")]
    for dependency in sorted(metadata["packages"], key=lambda item: (item["name"], item["version"])):
        if not dependency["source"]:
            continue
        manifest = Path(dependency["manifest_path"])
        for path in sorted(manifest.parent.iterdir()):
            base = path.name.upper().replace("-", ".").split(".")[0]
            if base in {"LICENSE", "COPYING", "NOTICE"} and path.is_file():
                heading = f"{dependency['name']} {dependency['version']} — {path.name}"
                notices.append(f"{heading}\n\n{path.read_text().strip()}")
    (PACKAGE / "LICENSE.codex-layout").write_text("\n\n-----\n\n".join(notices) + "\n")


if __name__ == "__main__":
    build(sys.argv[1])
