"""The data model: accounts, sessions, vaults, connections, host keys, session history, settings.

What is secret is stored encrypted and never in the clear:

* ``Account.vault_wrapped`` is the vault key, wrapped with a key derived from the account's password.
  The server keeps the unwrapped key only in memory while the vault is open (``services/vault.py``).
* ``VaultKey.private_key_enc`` and ``VaultPassword.password_enc`` are encrypted with that vault key.
  Without the account's password nobody reads them, the operator included.
* Server-side secrets (OIDC client secret, TOTP seeds) are encrypted with ``secret.key``.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, LargeBinary, String, Text, UniqueConstraint
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column
from sqlalchemy.types import TypeDecorator


def utcnow() -> datetime:
    return datetime.now(UTC)


class UtcDateTime(TypeDecorator[datetime]):
    """SQLite forgets the time zone. Stored as UTC, read back as UTC with the zone attached."""

    impl = DateTime
    cache_ok = True

    def process_bind_param(self, value: datetime | None, dialect: Any) -> datetime | None:
        if value is None:
            return None
        if value.tzinfo is None:
            raise ValueError("naive datetime")
        return value.astimezone(UTC).replace(tzinfo=None)

    def process_result_value(self, value: datetime | None, dialect: Any) -> datetime | None:
        return None if value is None else value.replace(tzinfo=UTC)


class Base(DeclarativeBase):
    pass


class Setting(Base):
    __tablename__ = "settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON, nullable=True)


OPERATOR = "operator"
MEMBER = "member"
ROLES = (OPERATOR, MEMBER)

SIGN_IN_PASSWORD = "password"
SIGN_IN_OIDC = "oidc"


class Account(Base):
    __tablename__ = "accounts"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(64), unique=True)
    role: Mapped[str] = mapped_column(String(16), default=MEMBER)
    sign_in: Mapped[str] = mapped_column(String(16), default=SIGN_IN_PASSWORD)
    #: Argon2id. Empty for accounts that only sign in via OIDC.
    password_hash: Mapped[str] = mapped_column(Text, default="")
    email: Mapped[str] = mapped_column(String(255), default="")
    #: The subject at the one provider of nextrmnl 0.4 and before. Read once by the migration to the provider list,
    #: then kept for one version as the way back: it always says what the link to the entry ``oidc`` says
    #: (``services/oidc_store.mirror_legacy``). Links live in ``oidc_links``.
    oidc_subject: Mapped[str] = mapped_column(String(255), default="")
    #: Providers the operator unlinked this account from, as a JSON list of their names, until the account has seen
    #: it on its own page. A server default, so that the version before (which knows no such column) can still add
    #: accounts to a database this version made.
    oidc_unlinked: Mapped[str] = mapped_column(Text, default="", server_default="")
    #: TOTP seed, encrypted with the server secret. Empty: no second factor.
    totp_secret_enc: Mapped[str] = mapped_column(Text, default="")
    #: SHA-256 hashes of the unused recovery codes, as a JSON list. Empty: none left, or no second factor.
    totp_recovery: Mapped[str] = mapped_column(Text, default="")
    #: The time step of the last accepted code; a code at or before it is a replay and is refused.
    totp_last_step: Mapped[int] = mapped_column(Integer, default=0)
    #: Salt and wrapped vault key. Both empty until the vault is set up (OIDC accounts choose a vault password).
    vault_salt: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    vault_wrapped: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    #: The Argon2 costs the vault key was wrapped with (JSON). Empty: the installation's current costs.
    vault_kdf: Mapped[str] = mapped_column(Text, default="")
    #: Terminal and clipboard preferences, free JSON for the frontend.
    prefs: Mapped[Any] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_seen_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    failed_logins: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    #: A guest account ends here: no sign-in, no session, its terminals close. Never set for the operator.
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)

    @property
    def expired(self) -> bool:
        return self.role != OPERATOR and self.expires_at is not None and self.expires_at <= utcnow()

    @property
    def vault_ready(self) -> bool:
        return self.vault_wrapped is not None and self.vault_salt is not None


class AuthSession(Base):
    """A browser session. Only the hash of the token is stored; the token itself lives in the cookie."""

    __tablename__ = "auth_sessions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    last_seen_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    ip: Mapped[str] = mapped_column(String(64), default="")
    user_agent: Mapped[str] = mapped_column(String(255), default="")
    #: The sign-in came through a provider that is trusted with the second factor ("The provider checks the second
    #: factor itself"): the requirement for an own second factor does not hold for this session, as it does for a
    #: session that began with the password. A server default, so that the version before (which knows no such
    #: column) can still start sessions in a database this version made.
    via_trusted_provider: Mapped[bool] = mapped_column(Boolean, default=False, server_default="0")


class OidcProvider(Base):
    """A sign-in provider (OpenID Connect), one row each, with the columns of the shared module. Read and written
    only through ``services/oidc_store.py`` for the shared module ``vendor/nexoidc``."""

    __tablename__ = "oidc_providers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    #: Part of the callback address ``/api/oidc/<slug>/callback``; fixed once made.
    slug: Mapped[str] = mapped_column(String(40), unique=True)
    #: The name on the sign-in button.
    label: Mapped[str] = mapped_column(String(64))
    #: Stored without blanks and without a slash at the end.
    issuer: Mapped[str] = mapped_column(String(500))
    client_id: Mapped[str] = mapped_column(String(255))
    #: Encrypted with ``secret.key`` under the context ``oidc-provider:<id>``; empty for a public client.
    client_secret_enc: Mapped[str] = mapped_column(Text, default="")
    scopes: Mapped[str] = mapped_column(String(500), default="openid profile email")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    #: "New people get an account": off from the start.
    auto_create: Mapped[bool] = mapped_column(Boolean, default=False)
    #: "The provider checks the second factor itself": on from the start.
    trusts_second_factor: Mapped[bool] = mapped_column(Boolean, default=True)
    #: "" by hand, "authentik" made by the authentik button.
    managed: Mapped[str] = mapped_column(String(20), default="")
    position: Mapped[int] = mapped_column(Integer, default=0)
    #: A callback path the provider knew before (only a migration sets it); "" is the standard one.
    redirect_path: Mapped[str] = mapped_column(String(300), default="")
    #: The redirect address the authentik button registered last; "" for an entry by hand or one the button made
    #: before the module kept it. Only the button writes it (``ProviderValues.registered_redirect``).
    registered_redirect: Mapped[str] = mapped_column(String(500), default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class OidcLink(Base):
    """One identity at one provider, bound to one account. Found only by ``(provider_id, subject)``, never by an
    address: ``email`` is for display."""

    __tablename__ = "oidc_links"
    __table_args__ = (
        UniqueConstraint("provider_id", "subject", name="uq_oidc_link_subject"),
        UniqueConstraint("provider_id", "account_id", name="uq_oidc_link_account"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    provider_id: Mapped[int] = mapped_column(ForeignKey("oidc_providers.id", ondelete="CASCADE"), index=True)
    subject: Mapped[str] = mapped_column(String(255))
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    #: The ``iss`` of the token that made the link (with Entra ``common`` the real tenant).
    issuer: Mapped[str] = mapped_column(String(500))
    email: Mapped[str | None] = mapped_column(String(320), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class ApiKey(Base):
    """A read-only key for dashboards such as nexdeck. Only the hash is stored; the key is shown once."""

    __tablename__ = "api_keys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    name: Mapped[str] = mapped_column(String(64))
    #: The first characters of the key, so the operator can tell keys apart without seeing one again.
    prefix: Mapped[str] = mapped_column(String(16))
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    #: The operator who made it. The key reads what that account may read, and stops when it is no operator.
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class Invite(Base):
    __tablename__ = "invites"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    #: Suggested name, may be changed when accepting.
    name: Mapped[str] = mapped_column(String(64), default="")
    role: Mapped[str] = mapped_column(String(16), default=MEMBER)
    created_by: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    expires_at: Mapped[datetime] = mapped_column(UtcDateTime)
    #: The account created from this invitation is a guest until then. Empty: no end.
    account_expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


KEY_TYPES = ("ed25519", "rsa", "ecdsa")


class VaultKey(Base):
    __tablename__ = "vault_keys"
    __table_args__ = (UniqueConstraint("account_id", "name", name="uq_vault_key_name"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    key_type: Mapped[str] = mapped_column(String(16))
    #: Bits for RSA, curve size for ECDSA, 256 for Ed25519.
    bits: Mapped[int] = mapped_column(Integer, default=0)
    fingerprint: Mapped[str] = mapped_column(String(80))
    public_key: Mapped[str] = mapped_column(Text)
    #: The private key in OpenSSH format, encrypted with the vault key.
    private_key_enc: Mapped[bytes] = mapped_column(LargeBinary)
    #: The key file itself carries a passphrase; nextrmnl asks for it on every connection.
    has_passphrase: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)


class VaultPassword(Base):
    __tablename__ = "vault_passwords"
    __table_args__ = (UniqueConstraint("account_id", "connection_id", name="uq_vault_password"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    connection_id: Mapped[int] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"), index=True)
    password_enc: Mapped[bytes] = mapped_column(LargeBinary)
    changed_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    #: The target the password was stored for. A shared connection belongs to somebody else, who may point it
    #: elsewhere later; the password goes only to the host, port and user it was given for.
    host: Mapped[str] = mapped_column(String(255), default="")
    port: Mapped[int] = mapped_column(Integer, default=0)
    user: Mapped[str] = mapped_column(String(64), default="")


AUTH_KEY = "key"
AUTH_PASSWORD = "password"
AUTH_ASK = "ask"
AUTH_METHODS = (AUTH_KEY, AUTH_PASSWORD, AUTH_ASK)


class Connection(Base):
    __tablename__ = "connections"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    group: Mapped[str] = mapped_column(String(64), default="")
    host: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer, default=22)
    user: Mapped[str] = mapped_column(String(64), default="root")
    auth: Mapped[str] = mapped_column(String(16), default=AUTH_KEY)
    #: The owner's key. Whoever the connection is shared with signs in with their own vault.
    key_id: Mapped[int | None] = mapped_column(ForeignKey("vault_keys.id", ondelete="SET NULL"), nullable=True)
    jump_id: Mapped[int | None] = mapped_column(ForeignKey("connections.id", ondelete="SET NULL"), nullable=True)
    keepalive: Mapped[bool] = mapped_column(Boolean, default=True)
    start_command: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class ConnectionShare(Base):
    """Name, address and settings are shared; access never is.

    The member signs in with their own user name and their own key or password: ``user`` empty means the
    owner's user name, ``auth`` is the member's method, ``key_id`` a key from the member's own vault.
    """

    __tablename__ = "connection_shares"

    connection_id: Mapped[int] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    user: Mapped[str] = mapped_column(String(64), default="")
    auth: Mapped[str] = mapped_column(String(16), default=AUTH_ASK)
    key_id: Mapped[int | None] = mapped_column(ForeignKey("vault_keys.id", ondelete="SET NULL"), nullable=True)
    #: The member's own command after sign-in. The owner's command never runs in a member's shell.
    start_command: Mapped[str] = mapped_column(String(255), default="")
    #: The share ends here: the connection disappears for the member and their terminals on it close. The row
    #: stays, so the owner sees it ran out and can extend it.
    expires_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)

    @property
    def active(self) -> bool:
        return self.expires_at is None or self.expires_at > utcnow()


def active_share(db: Any, connection_id: int, account_id: int) -> ConnectionShare | None:
    """The share that gives an account access right now: present and not run out."""
    share = db.get(ConnectionShare, {"connection_id": connection_id, "account_id": account_id})
    return share if share is not None and share.active else None


class ConnectionPlace(Base):
    """Where a connection stands in the list of one account, once that account has put its list in an order of its
    own. No rows for an account means its list is sorted by name.

    Each account has its own places, because a shared connection stands in several lists. The rows go with the
    connection and with the account, so a new connection never inherits the place of one that is gone. A table of
    its own and no column, so that the version before starts on this database unchanged.
    """

    __tablename__ = "connection_places"

    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), primary_key=True)
    connection_id: Mapped[int] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"), primary_key=True)
    position: Mapped[int] = mapped_column(Integer, default=0)


class Passkey(Base):
    """A passkey or security key as the second factor of a password account (WebAuthn). Only the public key is
    stored; the private one never leaves the device. A passkey does not replace the password: the vault opens
    with the password alone."""

    __tablename__ = "passkeys"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    #: The authenticator's counter; one that goes backwards points to a cloned key.
    sign_count: Mapped[int] = mapped_column(Integer, default=0)
    transports: Mapped[Any] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class Snippet(Base):
    """A command an account keeps at hand. Only its owner sees it; it is text, not a secret, and goes into backups
    like the connections do. Nothing runs it on its own: the browser types it into a terminal, Enter is the
    person's."""

    __tablename__ = "snippets"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(64))
    command: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)


class HostKey(Base):
    """The host keys nextrmnl has been told to trust, like a known_hosts file for the whole installation."""

    __tablename__ = "host_keys"
    __table_args__ = (UniqueConstraint("host", "port", name="uq_host_key"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    host: Mapped[str] = mapped_column(String(255))
    port: Mapped[int] = mapped_column(Integer, default=22)
    key_type: Mapped[str] = mapped_column(String(32))
    #: Base64 of the public key blob, as in known_hosts.
    public_key: Mapped[str] = mapped_column(Text)
    fingerprint: Mapped[str] = mapped_column(String(80))
    trusted_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow)
    trusted_by: Mapped[str] = mapped_column(String(64), default="")


END_RUNNING = "running"
END_NORMAL = "normal"
END_FAILED = "failed"
END_HOSTKEY = "hostkey"
END_CUT = "cut"


class SessionRecord(Base):
    """Who connected where and when. Never what was typed."""

    __tablename__ = "session_records"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("accounts.id", ondelete="CASCADE"), index=True)
    connection_id: Mapped[int | None] = mapped_column(
        ForeignKey("connections.id", ondelete="SET NULL"), nullable=True, index=True
    )
    #: Name of the connection at the time, kept even if it is deleted later.
    name: Mapped[str] = mapped_column(String(64), default="")
    target: Mapped[str] = mapped_column(String(320), default="")
    from_ip: Mapped[str] = mapped_column(String(64), default="")
    started_at: Mapped[datetime] = mapped_column(UtcDateTime, default=utcnow, index=True)
    ended_at: Mapped[datetime | None] = mapped_column(UtcDateTime, nullable=True)
    end: Mapped[str] = mapped_column(String(16), default=END_RUNNING)
    #: Short English reason for a failure. Never contains secrets.
    detail: Mapped[str] = mapped_column(String(255), default="")
