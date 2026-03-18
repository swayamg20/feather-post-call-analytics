const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const { sequelize } = require('./models');
const {
  startTestHandler,
  getPostCallAnalysisHandler,
  handleVoiceWsConnection,
} = require('./controller/postCallController');

const PORT = Number(process.env.PORT || 3000);

const app = express();
app.use(express.json());

app.get('/', (req, res) => {
  res.json({
    ok: true,
    message: 'Voice-agent post-call analysis service running',
    endpoints: [
      'GET /start-test?agentId=agent-123&testName=Smoke&version=v1',
      'WS  /voice-stream?testId=<id>',
      'GET /post-call-analysis/:testId',
    ],
  });
});

app.get('/start-test', startTestHandler);
app.get('/post-call-analysis/:testId', getPostCallAnalysisHandler);

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/voice-stream' });
wss.on('connection', handleVoiceWsConnection);

async function start() {
  try {
    await sequelize.authenticate();
    await sequelize.sync();

    server.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
      console.log(`WebSocket endpoint: ws://localhost:${PORT}/voice-stream?testId=<id>`);
    });
  } catch (error) {
    console.error('Failed to boot server:', error);
    process.exit(1);
  }
}

start();