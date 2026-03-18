const { Test, PostCallAnalysis } = require('../models');

// In-memory call buffers keyed by testId; DB stores final analysis.
const activeCalls = new Map();

function average(values) {
  if (!values.length) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function parseTestId(value) {
  const testId = Number(value);
  if (!Number.isInteger(testId) || testId <= 0) return null;
  return testId;
}

function normalizeEventType(type) {
  const normalized = String(type || '').trim().toLowerCase();
  const aliases = {
    onusermessage: 'user_message',
    usermessage: 'user_message',
    onagentmessage: 'agent_message',
    agentmessage: 'agent_message',
    endcall: 'end_call',
    end_call: 'end_call',
  };
  return aliases[normalized] || normalized;
}

function getOrCreateCallState(testId) {
  if (!activeCalls.has(testId)) {
    activeCalls.set(testId, {
      startedAt: new Date().toISOString(),
      endedAt: null,
      events: [],
      wsConnections: 0,
      finalizingPromise: null,
      finalAnalysis: null,
    });
  }
  return activeCalls.get(testId);
}

function buildAnalysisFromEvents(state) {
  const messages = state.events.filter(
    (event) => event.type === 'user_message' || event.type === 'agent_message',
  );

  const transcript = messages.map((event) => ({
    speaker: event.type === 'user_message' ? 'user' : 'agent',
    text: event.text || '',
    timestamp: event.timestamp,
  }));

  const sttLatencies = state.events
    .map((event) => Number(event.sttLatencyMs))
    .filter((value) => Number.isFinite(value));
  const llmLatencies = state.events
    .map((event) => Number(event.llmLatencyMs))
    .filter((value) => Number.isFinite(value));
  const ttsLatencies = state.events
    .map((event) => Number(event.ttsLatencyMs))
    .filter((value) => Number.isFinite(value));

  const requiredToolCalls = state.events
    .filter((event) => event.type === 'required_tool_call' && event.toolName)
    .map((event) => event.toolName);
  const executedToolCalls = state.events
    .filter((event) => event.type === 'tool_call' && event.toolName)
    .map((event) => event.toolName);
  const missedToolCalls = requiredToolCalls.filter(
    (toolName) => !executedToolCalls.includes(toolName),
  );

  const avgStt = average(sttLatencies);
  const avgLlm = average(llmLatencies);
  const avgTts = average(ttsLatencies);
  const avgLatency =
    average([avgStt, avgLlm, avgTts].filter((value) => Number.isFinite(value))) || 0;

  const latencyScore = clamp(100 - avgLatency / 30, 0, 100);
  const toolScore = requiredToolCalls.length
    ? clamp(100 - (missedToolCalls.length / requiredToolCalls.length) * 100, 0, 100)
    : 100;
  const conversationScore = clamp(messages.length * 7, 20, 100);
  const overallScore = Math.round(
    latencyScore * 0.35 + toolScore * 0.35 + conversationScore * 0.3,
  );

  return {
    generatedAt: new Date().toISOString(),
    overallScore,
    summary:
      overallScore >= 80
        ? 'Strong call quality: low latency and coherent back-and-forth.'
        : overallScore >= 60
          ? 'Decent call quality: acceptable flow with room for latency/tool-call improvements.'
          : 'Call quality needs work: latency spikes or missing tool usage impacted response quality.',
    metrics: {
      turns: messages.length,
      avgSttLatencyMs: avgStt,
      avgLlmLatencyMs: avgLlm,
      avgTtsLatencyMs: avgTts,
      requiredToolCalls: requiredToolCalls.length,
      executedToolCalls: executedToolCalls.length,
      missedToolCalls,
    },
    transcript,
  };
}

async function finalizeAndPersistAnalysis(testId) {
  const state = getOrCreateCallState(testId);
  if (state.finalAnalysis) return state.finalAnalysis;
  if (state.finalizingPromise) return state.finalizingPromise;

  state.finalizingPromise = (async () => {
    const analysis = buildAnalysisFromEvents(state);
    state.finalAnalysis = analysis;

    await PostCallAnalysis.create({
      test_id: testId,
      analysisData: analysis,
    });

    await Test.update({ summary: analysis.summary }, { where: { id: testId } });
    return analysis;
  })();

  return state.finalizingPromise;
}

async function ingestEvent(testId, payload) {
  const state = getOrCreateCallState(testId);
  const eventType = normalizeEventType(payload.type);
  const timestamp = payload.timestamp || new Date().toISOString();

  const normalizedEvent = {
    ...payload,
    type: eventType,
    timestamp,
  };
  state.events.push(normalizedEvent);

  if (eventType === 'end_call') {
    state.endedAt = timestamp;
    const analysis = await finalizeAndPersistAnalysis(testId);
    return { eventType, analysis };
  }

  return { eventType, analysis: null };
}

async function startTestHandler(req, res) {
  try {
    const agentId = String(req.query.agentId || '').trim();
    const testName = String(req.query.testName || 'Voice Agent Smoke Test').trim();
    const version = String(req.query.version || 'v1').trim();

    if (!agentId) {
      return res.status(400).json({ ok: false, error: 'agentId query param is required' });
    }

    const test = await Test.create({
      agentId,
      testName,
      version,
    });

    const state = getOrCreateCallState(test.id);
    const startedAt = new Date().toISOString();
    state.startedAt = startedAt;
    state.events.push({
      type: 'test_started',
      source: 'start_test_api',
      timestamp: startedAt,
      testId: test.id,
      agentId: test.agentId,
      version: test.version,
    });

    const host = req.headers.host || 'localhost:3000';
    const forwardedProto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http');
    const wsProtocol = forwardedProto.includes('https') ? 'wss' : 'ws';
    const wsPath = `/voice-stream?testId=${test.id}`;
    const wsUrl = `${wsProtocol}://${host}${wsPath}`;

    return res.status(201).json({
      ok: true,
      status: 'running',
      test: {
        id: test.id,
        agentId: test.agentId,
        testName: test.testName,
        version: test.version,
        startedAt,
      },
      ws: {
        url: wsUrl,
        path: wsPath,
        startsIngestionOn: 'websocket_message',
        connectionState: 'waiting_for_client_connection',
        messageFormat: {
          type: 'user_message | agent_message | tool_call | required_tool_call | end_call',
          text: 'optional text content',
          toolName: 'optional tool name',
          sttLatencyMs: 'optional number',
          llmLatencyMs: 'optional number',
          ttsLatencyMs: 'optional number',
        },
      },
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }
}

async function getPostCallAnalysisHandler(req, res) {
  try {
    const testId = parseTestId(req.params.testId);
    if (!testId) {
      return res.status(400).json({ ok: false, error: 'testId must be a positive integer' });
    }

    const analysisRow = await PostCallAnalysis.findOne({
      where: { test_id: testId },
      order: [['id', 'DESC']],
    });

    if (!analysisRow) {
      return res.status(404).json({
        ok: false,
        error: 'No analysis found yet. Send end_call event first.',
      });
    }

    return res.json({
      ok: true,
      testId,
      analysis: analysisRow.analysisData,
      createdAt: analysisRow.createdAt,
    });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error.message });
  }
}

function handleVoiceWsConnection(ws, req) {
  let testId = null;
  let state = null;
  let isReady = false;
  const queuedPayloads = [];

  const processPayload = async (payload) => {
    if (!isReady) {
      queuedPayloads.push(payload);
      return;
    }

    const result = await ingestEvent(testId, payload);
    ws.send(
      JSON.stringify({
        ok: true,
        acceptedType: result.eventType,
        analysisReady: Boolean(result.analysis),
      }),
    );

    if (result.analysis) {
      ws.send(
        JSON.stringify({
          type: 'post_call_analysis_ready',
          testId,
          analysis: result.analysis,
        }),
      );
    }
  };

  ws.on('message', async (raw) => {
    try {
      const payload = JSON.parse(raw.toString());
      await processPayload(payload);
    } catch (error) {
      ws.send(JSON.stringify({ ok: false, error: error.message }));
    }
  });

  ws.on('close', () => {
    if (state) {
      state.wsConnections = Math.max(0, state.wsConnections - 1);
      state.events.push({
        type: 'ws_disconnected',
        source: 'server',
        timestamp: new Date().toISOString(),
      });
    }
  });

  (async () => {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    testId = parseTestId(url.searchParams.get('testId'));

    if (!testId) {
      ws.send(JSON.stringify({ ok: false, error: 'testId query param is required' }));
      ws.close(1008, 'testId query param is required');
      return;
    }

    const test = await Test.findByPk(testId);
    if (!test) {
      ws.send(JSON.stringify({ ok: false, error: `Unknown testId ${testId}` }));
      ws.close(1008, 'Unknown testId');
      return;
    }

    state = getOrCreateCallState(testId);
    state.wsConnections += 1;
    state.events.push({
      type: 'ws_connected',
      source: 'server',
      timestamp: new Date().toISOString(),
    });
    isReady = true;

    ws.send(
      JSON.stringify({
        ok: true,
        message: 'WebSocket connected',
        testId,
      }),
    );

    while (queuedPayloads.length) {
      const payload = queuedPayloads.shift();
      await processPayload(payload);
    }
  })().catch((error) => {
    ws.send(JSON.stringify({ ok: false, error: error.message }));
    ws.close(1011, 'Internal server error');
  });
}

module.exports = {
  startTestHandler,
  getPostCallAnalysisHandler,
  handleVoiceWsConnection,
};
