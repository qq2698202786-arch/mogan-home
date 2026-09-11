FROM python:3.11-slim
WORKDIR /test
RUN pip install --no-cache-dir requests==2.31.0
COPY test_query.py .
CMD ["python", "test_query.py"]
