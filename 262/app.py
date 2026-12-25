import json
import mimetypes
import sqlite3
from contextlib import contextmanager
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse


ROOT = Path(__file__).resolve().parent
DATABASE = ROOT / "billing.db"
MAX_BODY_SIZE = 1_000_000


@contextmanager
def connect_db():
    connection = sqlite3.connect(DATABASE)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        yield connection
        connection.commit()
    except BaseException:
        connection.rollback()
        raise
    finally:
        connection.close()


def initialize_db():
    with connect_db() as db:
        db.executescript(
            """
            CREATE TABLE IF NOT EXISTS customers (
                id INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                email TEXT NOT NULL DEFAULT '',
                phone TEXT NOT NULL DEFAULT '',
                address TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS invoices (
                id INTEGER PRIMARY KEY,
                invoice_number TEXT NOT NULL UNIQUE,
                customer_id INTEGER NOT NULL REFERENCES customers(id),
                issue_date TEXT NOT NULL,
                due_date TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('unpaid', 'paid', 'void')),
                tax_rate_basis_points INTEGER NOT NULL,
                subtotal_cents INTEGER NOT NULL,
                tax_cents INTEGER NOT NULL,
                total_cents INTEGER NOT NULL,
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS invoice_items (
                id INTEGER PRIMARY KEY,
                invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
                description TEXT NOT NULL,
                quantity INTEGER NOT NULL CHECK (quantity > 0),
                unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
                line_total_cents INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS invoices_customer_id_idx ON invoices(customer_id);
            CREATE INDEX IF NOT EXISTS invoices_status_due_date_idx ON invoices(status, due_date);
            """
        )


def cents_from_value(value, field_name):
    try:
        amount = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError(f"{field_name} must be a valid amount")
    if not amount.is_finite() or amount < 0 or amount > Decimal("999999999"):
        raise ValueError(f"{field_name} must be between 0 and 999999999")
    return int((amount * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def iso_date(value, field_name):
    try:
        return date.fromisoformat(value).isoformat()
    except (TypeError, ValueError):
        raise ValueError(f"{field_name} must be a valid date (YYYY-MM-DD)")


def invoice_dict(row):
    data = dict(row)
    data["tax_rate"] = data.pop("tax_rate_basis_points") / 100
    return data


class BillingHandler(BaseHTTPRequestHandler):
    server_version = "SimpleBilling/1.0"

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            raise ValueError("Invalid request body size")
        if length <= 0 or length > MAX_BODY_SIZE:
            raise ValueError("Request body must be between 1 byte and 1 MB")
        try:
            value = json.loads(self.rfile.read(length))
        except (json.JSONDecodeError, UnicodeDecodeError):
            raise ValueError("Request body must contain valid JSON")
        if not isinstance(value, dict):
            raise ValueError("Request body must be a JSON object")
        return value

    def do_GET(self):
        parsed = urlparse(self.path)
        try:
            if parsed.path == "/api/dashboard":
                self.get_dashboard()
            elif parsed.path == "/api/customers":
                self.get_customers()
            elif parsed.path == "/api/invoices":
                self.get_invoices(parse_qs(parsed.query))
            elif parsed.path.startswith("/api/invoices/"):
                self.get_invoice(parsed.path.rsplit("/", 1)[-1])
            else:
                self.serve_static(parsed.path)
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except sqlite3.Error:
            self.send_json(500, {"error": "A database error occurred"})

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            body = self.read_json()
            if parsed.path == "/api/customers":
                self.create_customer(body)
            elif parsed.path == "/api/invoices":
                self.create_invoice(body)
            else:
                self.send_json(404, {"error": "Endpoint not found"})
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except sqlite3.IntegrityError as error:
            self.send_json(400, {"error": f"Could not save record: {error}"})
        except sqlite3.Error:
            self.send_json(500, {"error": "A database error occurred"})

    def do_PATCH(self):
        parts = urlparse(self.path).path.strip("/").split("/")
        if len(parts) != 4 or parts[:2] != ["api", "invoices"] or parts[3] != "status":
            self.send_json(404, {"error": "Endpoint not found"})
            return
        try:
            invoice_id = int(parts[2])
            body = self.read_json()
            status = body.get("status")
            if status not in ("unpaid", "paid", "void"):
                raise ValueError("Status must be unpaid, paid, or void")
            with connect_db() as db:
                cursor = db.execute(
                    "UPDATE invoices SET status = ? WHERE id = ?", (status, invoice_id)
                )
                if cursor.rowcount == 0:
                    self.send_json(404, {"error": "Invoice not found"})
                    return
                self.send_json(200, {"ok": True})
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except sqlite3.Error:
            self.send_json(500, {"error": "A database error occurred"})

    def get_dashboard(self):
        today = date.today().isoformat()
        with connect_db() as db:
            totals = db.execute(
                """
                SELECT
                    COALESCE(SUM(CASE WHEN status = 'paid' THEN total_cents ELSE 0 END), 0) AS paid,
                    COALESCE(SUM(CASE WHEN status = 'unpaid' THEN total_cents ELSE 0 END), 0) AS outstanding,
                    COUNT(CASE WHEN status = 'unpaid' AND due_date < ? THEN 1 END) AS overdue_count,
                    COUNT(*) AS invoice_count
                FROM invoices
                """,
                (today,),
            ).fetchone()
            recent = db.execute(
                """
                SELECT i.*, c.name AS customer_name
                FROM invoices i JOIN customers c ON c.id = i.customer_id
                ORDER BY i.created_at DESC, i.id DESC LIMIT 6
                """
            ).fetchall()
            customer_count = db.execute("SELECT COUNT(*) FROM customers").fetchone()[0]
        self.send_json(
            200,
            {
                "paid_cents": totals["paid"],
                "outstanding_cents": totals["outstanding"],
                "overdue_count": totals["overdue_count"],
                "invoice_count": totals["invoice_count"],
                "customer_count": customer_count,
                "recent": [invoice_dict(row) for row in recent],
            },
        )

    def get_customers(self):
        with connect_db() as db:
            rows = db.execute(
                """
                SELECT c.*, COUNT(i.id) AS invoice_count
                FROM customers c LEFT JOIN invoices i ON i.customer_id = c.id
                GROUP BY c.id ORDER BY c.name COLLATE NOCASE
                """
            ).fetchall()
        self.send_json(200, [dict(row) for row in rows])

    def get_invoices(self, query):
        status = query.get("status", ["all"])[0]
        search = query.get("search", [""])[0].strip()
        clauses = []
        params = []
        if status in ("unpaid", "paid", "void"):
            clauses.append("i.status = ?")
            params.append(status)
        if search:
            clauses.append("(i.invoice_number LIKE ? OR c.name LIKE ?)")
            params.extend((f"%{search}%", f"%{search}%"))
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with connect_db() as db:
            rows = db.execute(
                f"""
                SELECT i.*, c.name AS customer_name
                FROM invoices i JOIN customers c ON c.id = i.customer_id
                {where}
                ORDER BY i.created_at DESC, i.id DESC
                """,
                params,
            ).fetchall()
        self.send_json(200, [invoice_dict(row) for row in rows])

    def get_invoice(self, invoice_id):
        try:
            invoice_id = int(invoice_id)
        except ValueError:
            self.send_json(400, {"error": "Invalid invoice ID"})
            return
        with connect_db() as db:
            invoice = db.execute(
                """
                SELECT i.*, c.name AS customer_name, c.email AS customer_email,
                    c.phone AS customer_phone, c.address AS customer_address
                FROM invoices i JOIN customers c ON c.id = i.customer_id WHERE i.id = ?
                """,
                (invoice_id,),
            ).fetchone()
            if invoice is None:
                self.send_json(404, {"error": "Invoice not found"})
                return
            items = db.execute(
                "SELECT description, quantity, unit_price_cents, line_total_cents "
                "FROM invoice_items WHERE invoice_id = ? ORDER BY id",
                (invoice_id,),
            ).fetchall()
        payload = invoice_dict(invoice)
        payload["items"] = [dict(item) for item in items]
        self.send_json(200, payload)

    def create_customer(self, body):
        name = self.text_field(body, "name", 160, required=True)
        email = self.text_field(body, "email", 254)
        phone = self.text_field(body, "phone", 40)
        address = self.text_field(body, "address", 500)
        if email and ("@" not in email or len(email.split("@", 1)[0]) == 0):
            raise ValueError("Enter a valid email address")
        with connect_db() as db:
            cursor = db.execute(
                "INSERT INTO customers (name, email, phone, address, created_at) "
                "VALUES (?, ?, ?, ?, ?)",
                (name, email, phone, address, datetime.now().isoformat(timespec="seconds")),
            )
            customer_id = cursor.lastrowid
        self.send_json(201, {"id": customer_id, "name": name})

    def create_invoice(self, body):
        try:
            customer_id = int(body.get("customer_id"))
        except (TypeError, ValueError):
            raise ValueError("Select a customer")
        issue_date = iso_date(body.get("issue_date"), "Issue date")
        due_date = iso_date(body.get("due_date"), "Due date")
        if due_date < issue_date:
            raise ValueError("Due date cannot be before the issue date")
        try:
            tax_rate = Decimal(str(body.get("tax_rate", 0)))
        except (InvalidOperation, ValueError):
            raise ValueError("Tax rate must be a valid percentage")
        if not tax_rate.is_finite() or tax_rate < 0 or tax_rate > 100:
            raise ValueError("Tax rate must be between 0 and 100")
        tax_basis_points = int((tax_rate * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
        raw_items = body.get("items")
        if not isinstance(raw_items, list) or not raw_items or len(raw_items) > 100:
            raise ValueError("Add between 1 and 100 invoice items")
        items = []
        subtotal = 0
        for item in raw_items:
            if not isinstance(item, dict):
                raise ValueError("Each invoice item must be an object")
            description = self.text_field(item, "description", 200, required=True)
            try:
                quantity = int(item.get("quantity"))
            except (TypeError, ValueError):
                raise ValueError("Item quantity must be a whole number")
            if quantity < 1 or quantity > 1_000_000:
                raise ValueError("Item quantity must be between 1 and 1000000")
            unit_price = cents_from_value(item.get("unit_price"), "Unit price")
            line_total = quantity * unit_price
            subtotal += line_total
            if subtotal > 99_999_999_999_999:
                raise ValueError("Invoice total is too large")
            items.append((description, quantity, unit_price, line_total))
        tax = (subtotal * tax_basis_points + 5000) // 10000
        total = subtotal + tax
        notes = self.text_field(body, "notes", 2000)
        with connect_db() as db:
            customer = db.execute("SELECT id FROM customers WHERE id = ?", (customer_id,)).fetchone()
            if customer is None:
                raise ValueError("Selected customer does not exist")
            sequence = db.execute(
                "SELECT COALESCE(MAX(id), 0) + 1 FROM invoices"
            ).fetchone()[0]
            invoice_number = f"INV-{date.today().year}-{sequence:04d}"
            cursor = db.execute(
                """
                INSERT INTO invoices (
                    invoice_number, customer_id, issue_date, due_date, status,
                    tax_rate_basis_points, subtotal_cents, tax_cents, total_cents,
                    notes, created_at
                ) VALUES (?, ?, ?, ?, 'unpaid', ?, ?, ?, ?, ?, ?)
                """,
                (
                    invoice_number,
                    customer_id,
                    issue_date,
                    due_date,
                    tax_basis_points,
                    subtotal,
                    tax,
                    total,
                    notes,
                    datetime.now().isoformat(timespec="seconds"),
                ),
            )
            invoice_id = cursor.lastrowid
            db.executemany(
                """
                INSERT INTO invoice_items (
                    invoice_id, description, quantity, unit_price_cents, line_total_cents
                ) VALUES (?, ?, ?, ?, ?)
                """,
                [(invoice_id, *item) for item in items],
            )
        self.send_json(201, {"id": invoice_id, "invoice_number": invoice_number})

    @staticmethod
    def text_field(body, key, max_length, required=False):
        value = body.get(key, "")
        if not isinstance(value, str):
            raise ValueError(f"{key.replace('_', ' ').capitalize()} must be text")
        value = value.strip()
        if required and not value:
            raise ValueError(f"{key.replace('_', ' ').capitalize()} is required")
        if len(value) > max_length:
            raise ValueError(f"{key.replace('_', ' ').capitalize()} is too long")
        return value

    def serve_static(self, path):
        relative = "index.html" if path in ("", "/") else path.lstrip("/")
        if relative not in {"index.html", "styles.css", "app.js"}:
            self.send_error(404)
            return
        file_path = ROOT / relative
        content = file_path.read_bytes()
        content_type = mimetypes.guess_type(str(file_path))[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", f"{content_type}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format_string, *args):
        print(f"{self.address_string()} - {format_string % args}")


if __name__ == "__main__":
    initialize_db()
    server = ThreadingHTTPServer(("127.0.0.1", 8000), BillingHandler)
    print("Billing app running at http://127.0.0.1:8000")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down billing app.")
        server.server_close()
