import { beforeAll, test } from 'vitest';
import WSMock from 'vitest-websocket-mock';

import { completeRttHandshake, disableSocketIdleTimeout } from '../../../tests/rtt-handshake.js';
import { NetworkTablesTypeInfos } from '../types/types.js';
import { LogLevel, setModuleLogLevel } from '../util/logger.js';

import { NetworkTablesJsonTopic } from './json-topic.js';
import { PubSubClient } from './pubsub.js';
import { NetworkTablesTopic } from './topic.js';

import type { BinaryMessageData, NetworkTablesTypeInfo, NetworkTablesTypes } from '../types/types.js';

const serverUrl = 'ws://localhost:5814/nt/pubsub-bench';

// Keep each bench call around a millisecond of work so CodSpeed's single-call simulation is stable.
const UPDATES_PER_BATCH = 1_000;
const PENDING_PUBLISHES = 50;
const PUBLISH_CYCLES = 5;

let client: PubSubClient;
let onTopicUpdate: (message: BinaryMessageData) => void;

interface ValueCase {
  label: string;
  typeInfo: NetworkTablesTypeInfo;
  values: [NetworkTablesTypes, NetworkTablesTypes];
}

// Alternate between two values so every update is a real change.
const valueCases: ValueCase[] = [
  { label: 'boolean', typeInfo: NetworkTablesTypeInfos.kBoolean, values: [true, false] },
  { label: 'string', typeInfo: NetworkTablesTypeInfos.kString, values: ['auto', 'teleop'] },
  {
    label: 'double[]',
    typeInfo: NetworkTablesTypeInfos.kDoubleArray,
    values: [
      [1.5, 2.5, 3.5, 4.5, 5.5, 6.5],
      [6.5, 5.5, 4.5, 3.5, 2.5, 1.5],
    ],
  },
  {
    label: 'json',
    typeInfo: NetworkTablesTypeInfos.kJson,
    values: [
      JSON.stringify({ mode: 'auto', targets: [1, 2, 3], pose: { x: 1.2, y: 3.4, rot: 0.5 } }),
      JSON.stringify({ mode: 'teleop', targets: [4, 5], pose: { x: 2.2, y: 1.4, rot: 1.5 } }),
    ],
  },
];

const topicIds = new Map<string, number>();
let pendingAnnounceFrame: string;
const pendingNames = Array.from({ length: PENDING_PUBLISHES }, (_, i) => `/bench/pending/${i}`);
const PENDING_PUBUID_BASE = 10_000;

beforeAll(async () => {
  setModuleLogLevel('socket', LogLevel.SILENT);
  setModuleLogLevel('messenger', LogLevel.SILENT);
  setModuleLogLevel('pubsub', LogLevel.SILENT);

  const server = new WSMock(serverUrl);
  client = PubSubClient.getInstance(serverUrl);
  await server.connected;
  await completeRttHandshake(server, client.messenger.socket);
  disableSocketIdleTimeout(client.messenger.socket);
  client.messenger.socket.stopAutoConnect();

  valueCases.forEach((valueCase, index) => {
    const name = `/bench/${valueCase.label}`;
    const id = index + 1;
    const topic =
      valueCase.typeInfo === NetworkTablesTypeInfos.kJson
        ? new NetworkTablesJsonTopic<object>(client, name, {})
        : new NetworkTablesTopic(client, name, valueCase.typeInfo, valueCase.values[0]);
    topic.announce({ name, id, type: valueCase.typeInfo[1], properties: {} });
    topicIds.set(valueCase.label, id);
  });

  onTopicUpdate = client['onTopicUpdate'].bind(client);

  pendingAnnounceFrame = JSON.stringify(
    pendingNames.map((name, i) => ({
      method: 'announce',
      params: { name, id: 1_000 + i, type: 'double', pubuid: PENDING_PUBUID_BASE + i, properties: {} },
    }))
  );
});

for (const valueCase of valueCases) {
  test(`onTopicUpdate: ${UPDATES_PER_BATCH} ${valueCase.label} updates`, async ({ bench }) => {
    const id = topicIds.get(valueCase.label)!;
    const typeNum = valueCase.typeInfo[0];
    const messages: BinaryMessageData[] = Array.from({ length: UPDATES_PER_BATCH }, (_, i) => ({
      topicId: id,
      serverTime: i,
      typeNum,
      value: valueCase.values[i % 2],
    }));

    await bench(`${UPDATES_PER_BATCH} ${valueCase.label} updates through onTopicUpdate`, () => {
      for (const message of messages) onTopicUpdate(message);
    }).run();
  });
}

test(`messenger: ${PUBLISH_CYCLES} announce frames each settling ${PENDING_PUBLISHES} pending publishes`, async ({
  bench,
}) => {
  const messenger = client.messenger;
  // Outgoing publish/unpublish frames aren't what's measured, and the mock server keeps every message it
  // receives (growing memory and GC noise across iterations), so drop them.
  messenger.socket.sendTextFrame = () => undefined;
  // Dispatch on the websocket itself so any per-publish websocket listeners also receive the frame.
  const event = () => new MessageEvent('message', { data: pendingAnnounceFrame });

  await bench(`${PUBLISH_CYCLES} announce frames, ${PENDING_PUBLISHES} pending publishes each`, async () => {
    for (let cycle = 0; cycle < PUBLISH_CYCLES; cycle++) {
      const pending = pendingNames.map((name, i) =>
        messenger.publish({ name, pubuid: PENDING_PUBUID_BASE + i, type: 'double', properties: {} })
      );
      messenger.socket.websocket.dispatchEvent(event());
      await Promise.all(pending);
      for (let i = 0; i < PENDING_PUBLISHES; i++) messenger.unpublish(PENDING_PUBUID_BASE + i);
    }
  }).run();
});
