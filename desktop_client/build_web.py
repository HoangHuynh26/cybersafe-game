"""Package the scenario client with pygbag and stage its static web files."""

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory


HERE = Path(__file__).resolve().parent
RUNTIME_FILES = (
    "main.py",
    "scenario_core.py",
    "scenarios.json",
    "assets/nunito.ttf",
    "assets/OFL-Nunito.txt",
    "assets/hero.jpg",
)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output",
        type=Path,
        default=HERE.parent / "app" / "static" / "scenario-wasm",
        help="Directory that will serve index.html and the game archive",
    )
    args = parser.parse_args()
    output = args.output.resolve()

    with TemporaryDirectory(prefix="cybersafe-pygbag-") as temporary:
        app = Path(temporary) / "cybersafe_scenarios"
        for entry in RUNTIME_FILES:
            destination = app / entry
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(HERE / entry, destination)

        subprocess.run(
            [
                sys.executable, "-X", "utf8", "-m", "pygbag", "--build", "--no_opt",
                "--ume_block", "0", "--width", "1024", "--height", "770",
                "--package", "vn.cybersafe.chibi.scenarios",
                "--title", "CyberSafe Chibi", str(app),
            ],
            check=True,
        )
        build = app / "build" / "web"
        for name in ("index.html", "cybersafe_scenarios.apk"):
            if not (build / name).is_file():
                raise RuntimeError(f"pygbag did not generate {name}")
        shutil.copytree(build, output, dirs_exist_ok=True)
    print(f"Browser build: {output}")


if __name__ == "__main__":
    main()
