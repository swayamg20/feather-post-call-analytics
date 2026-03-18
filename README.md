# Voice Agent Post-Call Analysis Service

Node service that ingests voice-agent conversation events (WebSocket only), computes post-call analysis on `end_call`, and persists the analysis in SQLite.

## Tech Stack

- Node.js
- Express
- WebSocket (`ws`)
- Sequelize + SQLite

## Project Structure

```txt
.
├── index.js
├── controller/
│   └── postCallController.js
├── models/
│   ├── database.js
│   ├── Test.js
│   ├── PostCallAnalysis.js
│   └── index.js
└── database.sqlite (created at runtime)
```

## Architecture

### Layers

1. `index.js` (bootstrap + wiring)
  - Starts Express + HTTP server
  - Attaches WebSocket server at `/voice-stream`
  - Wires routes to controller handlers
  - Boots DB (`sequelize.authenticate()`, `sequelize.sync()`)
2. `controller/postCallController.js` (pipeline logic)
  - Starts tests
  - Ingests events
  - Buffers per-call state in memory (`activeCalls`)
  - Triggers final analysis on `end_call`
  - Persists result to `post_call_analysis`
3. `models/*` (persistence)
  - Sequelize connection and model definitions
  - Model association: `Test hasMany PostCallAnalysis`

### Runtime Flow

```txt
GET /start-test
  -> create row in tests
  -> mark test as started (status=running)
  -> initialize in-memory state for testId

WS /voice-stream?testId=...
  -> validates testId + tracks ws_connected
  -> ingestion starts on first WS message
  -> user_message / agent_message / tool_call / required_tool_call events
  -> events buffered in activeCalls[testId]
  -> on end_call:
       buildAnalysisFromEvents(...)
       insert row in post_call_analysis
       update tests.summary

GET /post-call-analysis/:testId
  -> return latest persisted analysis for testId
```

## Database Schema

> Tables are created via Sequelize `sync()` at startup.

### `tests`

Tracks a test run/session.

```sql
CREATE TABLE tests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  test_name VARCHAR(255) NOT NULL,
  agent_id VARCHAR(255) NOT NULL,
  summary TEXT NULL,
  version VARCHAR(255) NOT NULL DEFAULT 'v1',
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL
);
```

### `post_call_analysis`

Stores analysis payload generated at call end.

```sql
CREATE TABLE post_call_analysis (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  test_id INTEGER NOT NULL,
  analysis_data JSON NOT NULL,
  created_at DATETIME NOT NULL,
  updated_at DATETIME NOT NULL,
  FOREIGN KEY (test_id) REFERENCES tests(id)
);
```

### Relationship

- One `tests` row can have many `post_call_analysis` rows (`test_id` FK).
- API currently returns the latest analysis row for a given test.

## Versioning

- Version is currently handled at **test-run level** via `tests.version`.
- `GET /start-test` accepts `version` query param, defaulting to `v1`.
- This lets you run the same scenario under different test versions (`v1`, `v2`, etc.) and compare outputs.

## API Contract

### `GET /`

Health + endpoint hints.

### `GET /start-test`

Starts a test run.

Query params:

- `agentId` (required)
- `testName` (optional, default: `Voice Agent Smoke Test`)
- `version` (optional, default: `v1`)

### `GET /post-call-analysis/:testId`

Returns latest persisted analysis for the given test.

## WebSocket Contract

### Connect

`ws://localhost:3000/voice-stream?testId=<id>`

`GET /start-test` marks a test as running and returns the WebSocket URL/path. Event ingestion starts when the client opens this WS connection and sends events.

### Accepted event types

- `user_message`
- `agent_message`
- `tool_call`
- `required_tool_call`
- `end_call` (triggers analysis + persistence)

### Example event

```json
{
  "type": "agent_message",
  "text": "I found options for your date",
  "llmLatencyMs": 680,
  "ttsLatencyMs": 420
}
```

## Analysis Output Shape

Persisted in `post_call_analysis.analysis_data`:

```json
{
  "generatedAt": "ISO timestamp",
  "overallScore": 71,
  "summary": "Decent call quality...",
  "metrics": {
    "turns": 2,
    "avgSttLatencyMs": 240,
    "avgLlmLatencyMs": 680,
    "avgTtsLatencyMs": 420,
    "requiredToolCalls": 1,
    "executedToolCalls": 1,
    "missedToolCalls": []
  },
  "transcript": [
    {
      "speaker": "user",
      "text": "I need a flight to Delhi",
      "timestamp": "ISO timestamp"
    }
  ]
}
```

## Run Locally

```bash
npm install
npm start
```

Dev mode:

```bash
npm run dev
```

Server starts on `http://localhost:3000`.