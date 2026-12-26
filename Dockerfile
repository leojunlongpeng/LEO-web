FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HOST=0.0.0.0 \
    PORT=8880 \
    ENABLE_SCHEDULER=1

WORKDIR /app

# Install Python dependencies first for layer caching
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Copy application code & sanitized cloud snapshot (no secrets, no raw strategy code)
COPY backend ./backend
COPY frontend ./frontend
COPY business_ai ./business_ai
COPY config/my_business_constraints.example.md ./config/my_business_constraints.example.md

# Create writable runtime data directory
RUN mkdir -p /app/data/logs /app/business_ai/data /app/config

EXPOSE 8880

# Single worker + 32 threads preserves SQLite WAL, in-memory cache, scheduler, and multiplayer room sync
CMD ["sh", "-c", "exec gunicorn --bind 0.0.0.0:${PORT:-8880} --workers 1 --threads 32 --timeout 120 backend.app:app"]
