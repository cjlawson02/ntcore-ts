import { NetworkTablesTypeInfos } from '../types/types.js';

import { NetworkTablesPrefixTopic } from './prefix-topic.js';
import { PubSubClient } from './pubsub.js';
import { NetworkTablesTopic } from './topic.js';

describe('PubSubClient', () => {
  let client: PubSubClient;

  beforeEach(() => {
    client = PubSubClient.getInstance('ws://localhost:5810');
  });

  afterEach(() => {
    client['topics'].clear();
    client['prefixTopics'].clear();
    client['knownTopicParams'].clear();
    client['inFlightOperations'].clear();
    client['_isCleaningUp'] = false;
  });

  it('returns the same instance when calling getInstance multiple times', () => {
    const instance1 = PubSubClient.getInstance('ws://localhost:5810');
    const instance2 = PubSubClient.getInstance('ws://localhost:5810');
    expect(instance1).toBe(instance2);
  });

  it('registers a topic', () => {
    const topic = { name: 'test', isRegular: () => true };
    client.registerTopic(topic as never);
    expect(client.getTopicFromName('test')).toBe(topic);
  });

  it('returns null from getTopicFromName when topic does not exist', () => {
    expect(client.getTopicFromName('nonexistent')).toBeNull();
  });

  it('updateServer sends value to messenger', () => {
    const topic = {
      name: 'test',
      id: 123,
      typeInfo: NetworkTablesTypeInfos.kString,
      isRegular: () => true,
    };
    client.registerTopic(topic as never);
    const sendToTopicSpy = vi.spyOn(client.messenger, 'sendToTopic').mockReturnValue(0);
    client.updateServer(topic as never, 'hello');
    expect(sendToTopicSpy).toHaveBeenCalledWith(topic, 'hello');
    sendToTopicSpy.mockRestore();
  });

  it('throws an error when trying to register a topic with the same name', () => {
    const topic1 = { name: 'test', isRegular: () => true };
    const topic2 = { name: 'test', isRegular: () => true };
    client.registerTopic(topic1 as never);
    expect(() => {
      client.registerTopic(topic2 as never);
    }).toThrow('Topic test already exists. Cannot register a topic with the same name.');
  });

  it('handles updates to a topic', () => {
    const topic = {
      name: 'test',
      id: 123,
      typeInfo: NetworkTablesTypeInfos.kString,
      validateWireValue: (value: never) => NetworkTablesTypeInfos.validateData(NetworkTablesTypeInfos.kString, value),
      updateValue: vi.fn(),
      isRegular: () => true,
    };
    client.registerTopic(topic as never);
    client['onTopicUpdate']({
      topicId: 123,
      value: 'test value',
      typeNum: NetworkTablesTypeInfos.kString[0],
      serverTime: Date.now(),
    });
    expect(topic.updateValue).toHaveBeenCalledWith('test value', expect.any(Number));
  });

  it('handles bad updates to a topic', () => {
    const topic = {
      name: 'test',
      id: 123,
      typeInfo: NetworkTablesTypeInfos.kBoolean,
      validateWireValue: (value: never) => NetworkTablesTypeInfos.validateData(NetworkTablesTypeInfos.kBoolean, value),
      updateValue: vi.fn(),
      isRegular: () => true,
    };
    client.registerTopic(topic as never);
    // Invalid value is skipped (logged) so remaining messages in the same frame can be processed
    client['onTopicUpdate']({
      topicId: 123,
      value: 'test value',
      typeNum: NetworkTablesTypeInfos.kString[0],
      serverTime: Date.now(),
    });
    expect(topic.updateValue).not.toHaveBeenCalled();
  });

  it('handles updates to a prefix topic', () => {
    const topic = {
      name: '/testprefix/',
      id: 123,
      updateValue: vi.fn(),
      isRegular: () => false,
      isPrefix: () => true,
    };
    const params = { id: 1234, name: '/testprefix/test' };
    client['knownTopicParams'].set(1234, params as never);
    client.registerTopic(topic as never);
    client['onTopicUpdate']({
      topicId: 1234,
      value: 'test value',
      serverTime: Date.now(),
    } as never);
    expect(topic.updateValue).toHaveBeenCalledWith(params, 'test value', expect.any(Number));
  });

  it('notifies prefix topics when notifyPrefixTopicsForLocalUpdate is called', () => {
    const prefixTopic = {
      name: '/',
      updateValue: vi.fn(),
      isRegular: () => false,
      isPrefix: () => true,
    };
    client.registerTopic(prefixTopic as never);
    const params = { id: 1, name: '/MyTable/Gyro', type: 'double', properties: {} };
    client.notifyPrefixTopicsForLocalUpdate(params, 1.234);
    expect(prefixTopic.updateValue).toHaveBeenCalledWith(params, 1.234, 0);
  });

  it('passes topic.getValue() to prefix topics on server update so protobuf decoded value is used', () => {
    const decodedValue = { x: 1, y: 2 };
    const rawValue = new Uint8Array(5);
    const topicMock = {
      name: '/proto/Pose',
      id: 42,
      typeInfo: NetworkTablesTypeInfos.kProtobuf,
      validateWireValue: (value: never) => NetworkTablesTypeInfos.validateData(NetworkTablesTypeInfos.kProtobuf, value),
      updateValue: vi.fn(),
      getValue: vi.fn().mockReturnValue(decodedValue),
      isRegular: () => true,
      isPrefix: () => false,
    };
    const prefixTopicMock = {
      name: '/',
      updateValue: vi.fn(),
      isRegular: () => false,
      isPrefix: () => true,
    };
    client['topics'].set('/proto/Pose', topicMock as never);
    client['knownTopicParams'].set(42, { id: 42, name: '/proto/Pose', type: 'protobuf', properties: {} });
    client['prefixTopics'].set('/', prefixTopicMock as never);

    client['onTopicUpdate']({
      topicId: 42,
      value: rawValue,
      typeNum: NetworkTablesTypeInfos.kProtobuf[0],
      serverTime: 1000,
    } as never);

    expect(topicMock.updateValue).toHaveBeenCalledWith(rawValue, 1000);
    expect(prefixTopicMock.updateValue).toHaveBeenCalledWith(
      expect.objectContaining({ name: '/proto/Pose' }),
      decodedValue,
      1000
    );
  });

  it('delivers buffered value update to prefix topic when announcement arrives after value', () => {
    const prefixTopic = {
      name: '/testprefix/',
      announce: vi.fn(),
      updateValue: vi.fn(),
      isRegular: () => false,
      isPrefix: () => true,
    };
    client.registerTopic(prefixTopic as never);
    // Value update arrives before announcement (unknown topic id)
    client['onTopicUpdate']({
      topicId: 1234,
      value: 'early value',
      typeNum: NetworkTablesTypeInfos.kString[0],
      serverTime: 1000,
    } as never);
    expect(prefixTopic.updateValue).not.toHaveBeenCalled();
    // Announcement arrives; should flush buffered value to prefix topic
    client['onTopicAnnounce']({ id: 1234, name: '/testprefix/test', type: 'string', properties: {} } as never);
    expect(prefixTopic.updateValue).toHaveBeenCalledWith(
      { id: 1234, name: '/testprefix/test', type: 'string', properties: {} },
      'early value',
      1000
    );
  });

  const kDouble = NetworkTablesTypeInfos.kDouble[0];

  it('replays announcement and latest value to a topic created after a prefix topic received them', () => {
    new NetworkTablesPrefixTopic(client, '/').subscribe(() => {});
    client['onTopicAnnounce']({ id: 7, name: '/table/value', type: 'double', properties: {} });
    client['onTopicUpdate']({ topicId: 7, value: 4.2, typeNum: kDouble, serverTime: 1000 });

    const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
    const callback = vi.fn();
    topic.subscribe(callback, { immediateNotify: true });

    expect(topic.id).toBe(7);
    expect(topic.getValue()).toBe(4.2);
    expect(callback).toHaveBeenCalledExactlyOnceWith(4.2, expect.objectContaining({ id: 7 }));

    // Later updates are routed to the topic by id
    client['onTopicUpdate']({ topicId: 7, value: 5, typeNum: kDouble, serverTime: 2000 });
    expect(topic.getValue()).toBe(5);
  });

  it('replays announcements and latest values to a prefix topic created after a topic received them', () => {
    const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
    topic.subscribe(() => {});
    client['onTopicAnnounce']({ id: 7, name: '/table/value', type: 'double', properties: {} });
    client['onTopicUpdate']({ topicId: 7, value: 4.2, typeNum: kDouble, serverTime: 1000 });

    const prefixTopic = new NetworkTablesPrefixTopic(client, '/table/');
    const callback = vi.fn();
    prefixTopic.subscribe(callback, { immediateNotify: true });

    expect(callback).toHaveBeenCalledExactlyOnceWith(4.2, expect.objectContaining({ id: 7, name: '/table/value' }));
  });

  describe('known state replay', () => {
    const announce = () => client['onTopicAnnounce']({ id: 7, name: '/table/value', type: 'double', properties: {} });
    const update = (value: number, serverTime: number) =>
      client['onTopicUpdate']({ topicId: 7, value, typeNum: kDouble, serverTime });

    it('delivers the replayed value once to the first subscriber without immediateNotify', () => {
      new NetworkTablesPrefixTopic(client, '/').subscribe(() => {});
      announce();
      update(4.2, 1000);

      const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
      const callback = vi.fn();
      topic.subscribe(callback);

      expect(callback).toHaveBeenCalledExactlyOnceWith(4.2, expect.objectContaining({ id: 7 }));
    });

    it('does not deliver replayed values to a topicsonly subscriber', () => {
      new NetworkTablesPrefixTopic(client, '/').subscribe(() => {});
      announce();
      update(4.2, 1000);

      const callback = vi.fn();
      new NetworkTablesPrefixTopic(client, '/table/').subscribe(callback, { topicsonly: true });

      expect(callback).not.toHaveBeenCalled();
    });

    it('does not overwrite a value the client set itself', () => {
      new NetworkTablesPrefixTopic(client, '/').subscribe(() => {});
      announce();
      update(3, 1000);
      const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
      topic['_publisher'] = true;
      topic['_wireValue'] = 5;

      topic.subscribe(() => {});

      expect(topic.getValue()).toBe(5);
    });

    it('replays a value this client published to a new prefix topic', () => {
      const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
      announce();
      topic['_publisher'] = true;
      topic['_wireValue'] = 5;

      const callback = vi.fn();
      new NetworkTablesPrefixTopic(client, '/table/').subscribe(callback, { immediateNotify: true });

      expect(callback).toHaveBeenCalledExactlyOnceWith(5, expect.objectContaining({ name: '/table/value' }));
    });

    it('does not replay values held only by topicsonly subscriptions', () => {
      new NetworkTablesPrefixTopic(client, '/').subscribe(() => {}, { topicsonly: true });
      announce();
      update(4.2, 1000);

      const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
      topic.subscribe(() => {});

      expect(topic.id).toBe(7);
      expect(topic.getValue()).toBeNull();
    });

    it('does not replay a value no subscription is keeping current', () => {
      const prefixTopic = new NetworkTablesPrefixTopic(client, '/');
      const subuid = prefixTopic.subscribe(() => {});
      announce();
      update(4.2, 1000);
      prefixTopic.unsubscribe(subuid);

      const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
      topic.subscribe(() => {});

      expect(topic.id).toBe(7);
      expect(topic.getValue()).toBeNull();
    });

    it('delivers each replayed value once when a prefix topic is resubscribed with immediateNotify', () => {
      new NetworkTablesPrefixTopic(client, '/').subscribe(() => {});
      const prefixTopic = new NetworkTablesPrefixTopic(client, '/table/');
      prefixTopic.subscribe(() => {});
      announce();
      update(4.2, 1000);
      prefixTopic.unsubscribeAll();

      const callback = vi.fn();
      prefixTopic.subscribe(callback, { immediateNotify: true });

      expect(callback).toHaveBeenCalledExactlyOnceWith(4.2, expect.objectContaining({ name: '/table/value' }));
    });

    it('still lets a topic publish after the replay announces it', () => {
      new NetworkTablesPrefixTopic(client, '/').subscribe(() => {});
      announce();

      const topic = new NetworkTablesTopic<number>(client, '/table/value', NetworkTablesTypeInfos.kDouble);
      topic.subscribe(() => {});

      expect(topic.publisher).toBe(false);
    });
  });

  it('handles announcements for a topic', () => {
    const topic = { name: 'test', announce: vi.fn(), isRegular: () => true, isPrefix: () => false };
    client.registerTopic(topic as never);
    client['onTopicAnnounce']({ id: 123, name: 'test' } as never);
    expect(client.getKnownTopicParams(123)).toEqual({ id: 123, name: 'test' });
    expect(topic.announce).toHaveBeenCalledWith({ id: 123, name: 'test' });
  });

  it('handles announcements for a prefix topic', () => {
    const topic = {
      name: '/testprefix/',
      announce: vi.fn(),
      updateValue: vi.fn(),
      isRegular: () => false,
      isPrefix: () => true,
    };
    client.registerTopic(topic as never);
    client['onTopicAnnounce']({ id: 1234, name: '/testprefix/test' } as never);
    expect(client.getKnownTopicParams(1234)).toEqual({ id: 1234, name: '/testprefix/test' });
    expect(topic.announce).toHaveBeenCalledWith({ id: 1234, name: '/testprefix/test' });
  });

  it('handles unannouncements for a topic', () => {
    const topic = {
      name: 'test',
      announce: vi.fn(),
      unannounce: vi.fn(),
      isRegular: () => true,
      isPrefix: () => false,
    };
    client.registerTopic(topic as never);
    client['onTopicAnnounce']({ id: 123, name: 'test' } as never);
    client['onTopicUnannounce']({ id: 123, name: 'test' } as never);
    expect(topic.unannounce).toHaveBeenCalled();
    // Verify cleanup: knownTopicParams and pendingValueUpdates are cleared by id
    expect(client.getKnownTopicParams(123)).toBeUndefined();
  });

  it('reinstantates topics', () => {
    const topic = {
      name: 'test',
      publisher: true,
      isRegular: () => true,
      isPrefix: () => false,
      announce: vi.fn(),
      unannounce: vi.fn(),
      resubscribeAll: vi.fn(),
      republish: vi.fn(),
    };
    const topic2 = {
      name: 'test2',
      publisher: true,
      isRegular: () => true,
      isPrefix: () => false,
      announce: vi.fn(),
      unannounce: vi.fn(),
      resubscribeAll: vi.fn(),
      republish: vi.fn(),
    };
    client.registerTopic(topic as never);
    client.registerTopic(topic2 as never);
    client.reinstantiate('ws://localhost:5810');
    expect(topic.resubscribeAll).toHaveBeenCalled();
    expect(topic2.resubscribeAll).toHaveBeenCalled();
    expect(topic.republish).toHaveBeenCalled();
    expect(topic2.republish).toHaveBeenCalled();
  });

  describe('getOrCreateInFlightOperation', () => {
    it('returns the same promise for concurrent calls with the same key', async () => {
      let callCount = 0;
      const operation = async () => {
        callCount++;
        await new Promise((resolve) => setTimeout(resolve, 100));
        return `result-${callCount}`;
      };

      const promise1 = client.getOrCreateInFlightOperation('test-key', operation);
      const promise2 = client.getOrCreateInFlightOperation('test-key', operation);
      const promise3 = client.getOrCreateInFlightOperation('test-key', operation);

      // All promises should be the same instance
      expect(promise1).toBe(promise2);
      expect(promise2).toBe(promise3);

      const results = await Promise.all([promise1, promise2, promise3]);

      // All should resolve to the same value
      expect(results[0]).toBe(results[1]);
      expect(results[1]).toBe(results[2]);
      expect(results[0]).toBe('result-1');

      // Operation should only be called once
      expect(callCount).toBe(1);
    });

    it('creates separate promises for different keys', async () => {
      let callCount = 0;
      const operation1 = async () => {
        callCount++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return `result-1-${callCount}`;
      };
      const operation2 = async () => {
        callCount++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        return `result-2-${callCount}`;
      };

      const promise1 = client.getOrCreateInFlightOperation('key-1', operation1);
      const promise2 = client.getOrCreateInFlightOperation('key-2', operation2);

      // Promises should be different instances
      expect(promise1).not.toBe(promise2);

      const results = await Promise.all([promise1, promise2]);

      // Results should be different (different operations with different return values)
      expect(results[0]).not.toBe(results[1]);
      expect(results[0]).toContain('result-1');
      expect(results[1]).toContain('result-2');

      // Operation should be called twice (once per key)
      expect(callCount).toBe(2);
    });

    it('cleans up the operation from the map after completion', async () => {
      const operation = async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return 'result';
      };

      const promise = client.getOrCreateInFlightOperation('cleanup-test', operation);
      expect(client['inFlightOperations'].has('cleanup-test')).toBe(true);

      await promise;

      // After completion, the operation should be removed from the map
      expect(client['inFlightOperations'].has('cleanup-test')).toBe(false);
    });

    it('cleans up the operation from the map after failure', async () => {
      const operation = async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        throw new Error('Operation failed');
      };

      const promise = client.getOrCreateInFlightOperation('cleanup-test-fail', operation);
      expect(client['inFlightOperations'].has('cleanup-test-fail')).toBe(true);

      await expect(promise).rejects.toThrow('Operation failed');

      // After failure, the operation should still be removed from the map
      expect(client['inFlightOperations'].has('cleanup-test-fail')).toBe(false);
    });

    it('allows retry after failure', async () => {
      let attemptCount = 0;
      const operation = async () => {
        attemptCount++;
        await new Promise((resolve) => setTimeout(resolve, 50));
        if (attemptCount === 1) {
          throw new Error('First attempt failed');
        }
        return 'success';
      };

      // First attempt should fail
      const promise1 = client.getOrCreateInFlightOperation('retry-test', operation);
      await expect(promise1).rejects.toThrow('First attempt failed');

      // After failure, map should be cleaned up
      expect(client['inFlightOperations'].has('retry-test')).toBe(false);

      // Second attempt should succeed
      const promise2 = client.getOrCreateInFlightOperation('retry-test', operation);
      const result = await promise2;
      expect(result).toBe('success');
      expect(attemptCount).toBe(2);
    });

    it('prevents new operations from starting during cleanup', async () => {
      const operation = async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return 'result';
      };

      // Start cleanup
      client.cleanup();

      // New operations should be rejected
      await expect(client.getOrCreateInFlightOperation('new-operation', operation)).rejects.toThrow(
        'Cannot start new operation: client is cleaning up'
      );
    });

    it('allows existing operations to complete during cleanup', async () => {
      let operationCompleted = false;
      const operation = async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        operationCompleted = true;
        return 'result';
      };

      // Start an operation before cleanup
      const promise = client.getOrCreateInFlightOperation('existing-operation', operation);

      // Start cleanup (this should not prevent the existing operation from completing)
      client.cleanup();

      // The existing operation should still complete
      const result = await promise;
      expect(result).toBe('result');
      expect(operationCompleted).toBe(true);
    });
  });
});
