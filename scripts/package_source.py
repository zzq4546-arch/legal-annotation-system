"""只打包已提交的项目源码，校验 ZIP 内容并生成 SHA-256。"""
import hashlib
from pathlib import Path, PurePosixPath
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT).decode("utf-8").strip()


def verify(path):
    with ZipFile(path) as archive:
        names = {name for name in archive.namelist() if not name.endswith("/")}
        required = {"start-pilot.cmd", "scripts/pilot.ps1", "apps/web/pilot.mjs",
                    "apps/web/package-lock.json", "apps/api/mvnw.cmd", "apps/api/pom.xml",
                    "docs/ACCEPTANCE.md", "docs/RELEASE.md", "docs/PILOT.md"}
        if required - names:
            raise ValueError(f"缺少入口文件 {sorted(required - names)}")
        for name in names:
            item = PurePosixPath(name.casefold())
            if (item.is_absolute() or "\\" in name or ":" in name or
                    set(item.parts) & {"..", ".local", ".git", "node_modules", "target", "dist", "sources"} or
                    item.name.startswith(".env") or item.name in {"credentials.json", "accounts.properties", "db.properties"} or
                    item.suffix.lower() in {".key", ".pem", ".p12", ".pfx", ".docx", ".pdf", ".log", ".zip"}):
                raise ValueError(f"请核对不应随包发布的文件 {name}")
        bad = archive.testzip()
        if bad:
            raise ValueError(f"ZIP 校验失败 {bad}")
        return len(names)


if __name__ == "__main__":
    if git("status", "--porcelain", "--", "."):
        raise SystemExit("项目有未提交的改动，请先核对交付版本。")
    commit = git("rev-parse", "HEAD")
    output = ROOT / ".local" / "releases"
    output.mkdir(parents=True, exist_ok=True)
    target = output / f"legal-annotation-{commit[:12]}.zip"
    # 在同卷临时目录完成检查，失败不发布半包。相同版本允许复验，不替换不同内容。
    with TemporaryDirectory(dir=output) as folder:
        temp = Path(folder) / "source.zip"
        git("archive", "--format=zip", f"--output={temp}", commit, ".")
        count = verify(temp)
        digest = hashlib.sha256(temp.read_bytes()).hexdigest()
        if target.exists():
            if hashlib.sha256(target.read_bytes()).hexdigest() != digest:
                raise SystemExit("同名交付包摘要不同，请保留原件并核对。")
        else:
            temp.rename(target)
    target.with_suffix(".sha256").write_text(f"{digest}  {target.name}\n", encoding="ascii")
    print(commit, count, digest, target, sep="\n")
