import os
from pathlib import Path

from dotenv import load_dotenv
from sqlalchemy import create_engine
from sqlalchemy.engine import make_url
from sqlalchemy.exc import ArgumentError
from sqlalchemy.orm import sessionmaker

PROJECT_ROOT = Path(__file__).resolve().parents[1]
load_dotenv(PROJECT_ROOT / ".env", override=False)

raw_url = os.getenv("DATABASE_URL", "").strip()
if not raw_url:
    raise RuntimeError(
        "DATABASE_URL is missing. Copy the Neon connection string from Neon Console > Connect into .env."
    )
try:
    database_url = make_url(raw_url)
except (ArgumentError, ValueError):
    raise RuntimeError("DATABASE_URL must be a valid PostgreSQL connection string.") from None

if database_url.drivername in {"postgres", "postgresql"}:
    database_url = database_url.set(drivername="postgresql+psycopg")
if database_url.drivername != "postgresql+psycopg":
    raise RuntimeError("DATABASE_URL must be a PostgreSQL URL compatible with psycopg.")

connection_options = {"connect_timeout": "10"}
if (database_url.host or "").lower().endswith(".neon.tech"):
    connection_options["sslmode"] = "require"
connection_options.update(database_url.query)

engine = create_engine(
    database_url.set(query=connection_options),
    pool_pre_ping=True,
    pool_size=3,
    max_overflow=5,
    pool_timeout=8,
    pool_recycle=300,
    connect_args={"prepare_threshold": None},
)
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
