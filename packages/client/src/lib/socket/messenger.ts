import { messengerLogger } from '../util/logger.js';

import { NetworkTablesSocket } from './socket.js';

import type { NetworkTablesTopic } from '../pubsub/topic.js';
import type {
  Message,
  PublishMessage,
  PublishMessageParams,
  SetPropertiesMessage,
  SetPropertiesMessageParams,
  SubscribeMessage,
  SubscribeMessageParams,
  UnpublishMessage,
  NetworkTablesTypes,
  BinaryMessageData,
  AnnounceMessageParams,
  UnannounceMessageParams,
  PropertiesMessageParams,
  AnnounceMessage,
  PropertiesMessage,
} from '../types/types.js';

interface PendingPublish {
  params: PublishMessageParams;
  resolve: (message: AnnounceMessage) => void;
  reject: (error: Error) => void;
}

interface PendingProperties {
  resolve: (message: PropertiesMessage) => void;
  reject: (error: Error) => void;
}

function addWaiter<W>(map: Map<string, Set<W>>, name: string, waiter: W) {
  let waiters = map.get(name);
  if (!waiters) {
    waiters = new Set();
    map.set(name, waiters);
  }
  waiters.add(waiter);
}

function removeWaiter<W>(map: Map<string, Set<W>>, name: string, waiter: W) {
  const waiters = map.get(name);
  if (!waiters) return;
  waiters.delete(waiter);
  if (waiters.size === 0) map.delete(name);
}

/** NetworkTables client. */
export class Messenger {
  private readonly _socket: NetworkTablesSocket;
  private readonly publications = new Map<number, PublishMessageParams>();
  private readonly subscriptions = new Map<number, SubscribeMessageParams>();
  private static _instances = new Map<string, Messenger>();
  private _currentPubUID = 0;
  private _currentSubUID = 0;
  private readonly _onAnnounce: (_: AnnounceMessageParams) => void;
  private readonly _onTopicProperties: (_: PropertiesMessageParams) => void;
  // In-flight publish/setProperties calls, keyed by topic name. Settled from the socket's
  // already-parsed text frames instead of each call re-parsing every frame itself.
  private readonly pendingPublishes = new Map<string, Set<PendingPublish>>();
  private readonly pendingProperties = new Map<string, Set<PendingProperties>>();

  /**
   * Gets the NetworkTablesSocket used by the Messenger.
   * @returns The NetworkTablesSocket used by the Messenger.
   */
  get socket() {
    return this._socket;
  }

  /**
   * Creates a new NetworkTables client.
   * @param serverUrl - The URL of the server to connect to.
   * @param onTopicUpdate - Called when a topic is updated.
   * @param onAnnounce - Called when a topic is announced.
   * @param onUnannounce - Called when a topic is unannounced.
   * @param onTopicProperties - Called when a topic's properties are updated.
   */
  private constructor(
    serverUrl: string,
    onTopicUpdate: (_: BinaryMessageData) => void,
    onAnnounce: (_: AnnounceMessageParams) => void,
    onUnannounce: (_: UnannounceMessageParams) => void,
    onTopicProperties: (_: PropertiesMessageParams) => void
  ) {
    this._onAnnounce = onAnnounce;
    this._onTopicProperties = onTopicProperties;
    this._socket = NetworkTablesSocket.getInstance(
      serverUrl,
      this.onSocketOpen,
      this.onSocketClose,
      onTopicUpdate,
      this.handleAnnounce,
      onUnannounce,
      this.handleProperties
    );
  }

  /**
   * Gets the instance of the NetworkTables client.
   * @param serverUrl - The URL of the server to connect to. This is not needed after the first call.
   * @param onTopicUpdate - Called when a topic is updated.
   * @param onAnnounce - Called when a topic is announced.
   * @param onUnannounce - Called when a topic is unannounced.
   * @param onTopicProperties - Called when a topic's properties are updated.
   * @returns The instance of the NetworkTables client.
   */
  static getInstance(
    serverUrl: string,
    onTopicUpdate: (_: BinaryMessageData) => void,
    onAnnounce: (_: AnnounceMessageParams) => void,
    onUnannounce: (_: UnannounceMessageParams) => void,
    onTopicProperties: (_: PropertiesMessageParams) => void
  ): Messenger {
    let instance = this._instances.get(serverUrl);
    if (!instance) {
      instance = new this(serverUrl, onTopicUpdate, onAnnounce, onUnannounce, onTopicProperties);
      this._instances.set(serverUrl, instance);
    }
    return instance;
  }

  /**
   * Reinstantiates the messenger by resetting the socket with a new URL.
   * @param serverUrl - The URL of the server to connect to.
   */
  reinstantiate(serverUrl: string) {
    messengerLogger.info('Reinstantiating messenger', {
      newUrl: serverUrl,
      subscriptionCount: this.subscriptions.size,
      publicationCount: this.publications.size,
    });
    this.rejectPending(new Error('Socket closed'));
    this._socket.stopAutoConnect();
    this._socket.reinstantiate(serverUrl);
    this._socket.startAutoConnect();
  }

  /**
   * Called when the socket opens.
   */
  onSocketOpen = () => {
    const subscriptionCount = this.subscriptions.size;
    const publicationCount = this.publications.size;
    messengerLogger.debug('Subscribing all topics', { count: subscriptionCount });
    // Send all subscriptions
    this.subscriptions.forEach((params) => {
      this.subscribe(params, true);
    });

    messengerLogger.debug('Publishing all topics', { count: publicationCount });
    // Re-send publish frames best-effort on reconnect.
    // Do not await announcements here (fire-and-forget) to avoid timers/rejections
    // outliving the reconnect event.
    this.publications.forEach((params) => {
      this.sendPublishFrames(params);
    });
  };

  /**
   * Called when the socket closes. Pending publish/setProperties calls were bound to that
   * connection, so they can no longer be acknowledged.
   */
  onSocketClose = () => {
    this.rejectPending(new Error('Socket closed'));
  };

  /**
   * Forwards an announcement and settles any publish waiting on that topic.
   * @param params - The announce params from the socket's parsed text frame.
   */
  private handleAnnounce = (params: AnnounceMessageParams) => {
    this._onAnnounce(params);
    const waiters = this.pendingPublishes.get(params.name);
    if (!waiters) return;
    for (const waiter of waiters) {
      if (params.pubuid === waiter.params.pubuid) {
        messengerLogger.debug('Announcement received', { topicName: params.name, pubuid: params.pubuid });
        waiter.resolve({ method: 'announce', params });
        continue;
      }
      // Topic announced by name but pubuid differs (e.g. the robot published first and the server
      // announced before processing our publish). Treat as success: merge our pubuid so the topic
      // marks us as publisher, then resolve.
      messengerLogger.debug('Announcement received (name match, pubuid override)', {
        topicName: params.name,
        serverPubuid: params.pubuid,
        ourPubuid: waiter.params.pubuid,
      });
      const mergedParams = { ...params, pubuid: waiter.params.pubuid };
      this._onAnnounce(mergedParams);
      waiter.resolve({ method: 'announce', params: mergedParams });
    }
  };

  /**
   * Forwards a properties update and settles any setProperties waiting on its ack.
   * @param params - The properties params from the socket's parsed text frame.
   */
  private handleProperties = (params: PropertiesMessageParams) => {
    this._onTopicProperties(params);
    if (!params.ack) return;
    const waiters = this.pendingProperties.get(params.name);
    if (!waiters) return;
    for (const waiter of waiters) {
      messengerLogger.debug('Properties ack received', { topicName: params.name });
      waiter.resolve({ method: 'properties', params });
    }
  };

  private rejectPending(error: Error) {
    for (const waiters of [...this.pendingPublishes.values(), ...this.pendingProperties.values()]) {
      for (const waiter of waiters) waiter.reject(error);
    }
  }

  /**
   * Publishes a topic to the server.
   * @param params - The publication parameters.
   * @param force - Whether to force the publication.
   * @returns The announcement parameters.
   */
  async publish(params: PublishMessageParams, force?: boolean): Promise<AnnounceMessage> {
    // Check if the topic is already published
    if (this.publications.has(params.pubuid) && !force) {
      messengerLogger.debug('Publish rejected', {
        topicName: params.name,
        pubuid: params.pubuid,
        reason: 'already published',
      });
      throw new Error('Topic is already published');
    }

    // Send (or queue, if offline) the publish frame now so it keeps its place relative to other
    // control frames, e.g. a setproperties issued right after publish().
    this.sendPublishFrames(params);

    // Register the waiter once the connection that delivers the publish is up; a close of that
    // connection rejects it. When offline, the queued frame is flushed during the handshake before
    // waitForConnection() resolves, and this continuation runs before any reply can arrive.
    if (!this.socket.isConnected()) {
      await this.socket.waitForConnection();
    }
    const websocket = this.socket.websocket;
    return new Promise((resolve, reject) => {
      messengerLogger.debug('Publish request initiated', {
        topicName: params.name,
        pubuid: params.pubuid,
        timeout: 3000,
        force,
      });

      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const settle = () => {
        if (settled) return false;
        settled = true;
        clearTimeout(timeoutId);
        removeWaiter(this.pendingPublishes, params.name, waiter);
        return true;
      };
      const waiter: PendingPublish = {
        params,
        resolve: (msg) => {
          if (!settle()) return;
          // Add the topic to the list of published topics
          this.publications.set(params.pubuid, params);
          messengerLogger.debug('Topic published', { topicName: params.name, pubuid: params.pubuid });
          resolve(msg);
        },
        reject: (error) => {
          if (!settle()) return;
          messengerLogger.trace('Publish rejected', { topicName: params.name, error: error.message });
          reject(error);
        },
      };
      addWaiter(this.pendingPublishes, params.name, waiter);

      timeoutId = setTimeout(() => {
        // The server may have registered the publisher even if we missed the announcement.
        // Skip this for a forced re-publish of a live publication so we don't drop it server-side.
        if (!this.publications.has(params.pubuid) && this.socket.websocket === websocket && this.socket.isConnected()) {
          this.socket.sendTextFrame({ method: 'unpublish', params: { pubuid: params.pubuid } });
        }
        waiter.reject(new Error(`Topic ${params.name} was not announced within 3 seconds (3000ms)`));
      }, 3000);
    });
  }

  /**
   * Whether the messenger currently tracks this publication (and will re-send it on reconnect).
   * @param pubuid - The publication ID.
   * @param name - The topic name.
   * @returns True if the publication is registered for this topic.
   */
  ownsPublication(pubuid: number, name: string): boolean {
    return this.publications.get(pubuid)?.name === name;
  }

  private sendPublishFrames(params: PublishMessageParams) {
    const message: PublishMessage = {
      method: 'publish',
      params,
    };
    this._socket.sendTextFrame(message);
  }

  /**
   * Unpublishes a topic from the server.
   * @param pubuid - The publication ID to unpublish.
   */
  unpublish(pubuid: number) {
    // Check if the topic is not published
    const params = this.publications.get(pubuid);
    if (!this.publications.delete(pubuid)) return;

    messengerLogger.debug('Topic unpublished', { pubuid, topicName: params?.name });
    // Send the message to the server
    const message: UnpublishMessage = {
      method: 'unpublish',
      params: {
        pubuid,
      },
    };

    this._socket.sendTextFrame(message);
  }

  /**
   * Subscribes to a topic.
   * @param params - The subscription parameters.
   * @param force - Whether to force the subscription.
   */
  subscribe(params: SubscribeMessageParams, force?: boolean) {
    if (this.subscriptions.has(params.subuid) && !force) {
      messengerLogger.debug('Subscription skipped', { subuid: params.subuid, reason: 'already exists' });
      return;
    }

    if (force) {
      messengerLogger.debug('Force subscribe', { subuid: params.subuid, topicNames: params.topics });
    }

    this.subscriptions.set(params.subuid, params);
    messengerLogger.debug('Subscription created', {
      subuid: params.subuid,
      topicNames: params.topics,
      prefix: params.options?.prefix || false,
    });

    // Create the message to send to the server
    const message: SubscribeMessage = {
      method: 'subscribe',
      params,
    };

    // Send the message to the server
    this._socket.sendTextFrame(message);
  }

  /**
   * Unsubscribes from a topic.
   * @param subuid - The subscription ID to unsubscribe from.
   */
  unsubscribe(subuid: number) {
    // Check if the topic is not subscribed
    const params = this.subscriptions.get(subuid);
    if (!this.subscriptions.has(subuid)) return;

    // Remove the topic from the list of subscribed topics
    this.subscriptions.delete(subuid);
    messengerLogger.debug('Unsubscribed from topic', { subuid, topicNames: params?.topics });

    // Send the message to the server
    const message: Message = {
      method: 'unsubscribe',
      params: {
        subuid,
      },
    };

    this._socket.sendTextFrame(message);
  }

  /**
   * Sets the properties of a topic.
   * @param params - The parameters to set
   * @returns The new properties of the topic.
   */
  async setProperties(params: SetPropertiesMessageParams): Promise<PropertiesMessage> {
    messengerLogger.debug('Properties update initiated', { topicName: params.name, update: params.update });
    // Create the message to send to the server
    const message: SetPropertiesMessage = {
      method: 'setproperties',
      params,
    };

    // Send (or queue, if offline) now so the frame keeps call order with other control frames.
    this._socket.sendTextFrame(message);

    // Register the ack waiter once the delivering connection is up (see publish()).
    if (!this.socket.isConnected()) {
      await this.socket.waitForConnection();
    }
    return new Promise((resolve, reject) => {
      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      let settled = false;
      const settle = () => {
        if (settled) return false;
        settled = true;
        clearTimeout(timeoutId);
        removeWaiter(this.pendingProperties, params.name, waiter);
        return true;
      };
      const waiter: PendingProperties = {
        resolve: (msg) => {
          if (settle()) resolve(msg);
        },
        reject: (error) => {
          if (!settle()) return;
          messengerLogger.trace('Properties update rejected', { topicName: params.name, error: error.message });
          reject(error);
        },
      };
      addWaiter(this.pendingProperties, params.name, waiter);

      // Reject the promise if an ACK is not received within 3 seconds
      timeoutId = setTimeout(() => {
        waiter.reject(new Error(`Properties for topic ${params.name} were not acknowledged within 3 seconds`));
      }, 3000);
    });
  }

  /**
   * Send data to a topic.
   * This should only be called by the PubSubClient.
   * @param topic - The topic to update.
   * @param value - The value to update the topic to.
   * @returns The timestamp of the update, or -1 if the socket is not connected.
   */
  sendToTopic<TWire extends NetworkTablesTypes, TPublic = TWire>(
    topic: NetworkTablesTopic<TWire, TPublic>,
    value: TWire
  ) {
    const typeInfo = topic.typeInfo;

    if (!topic.publisher || topic.pubuid == null) {
      throw new Error(`Topic ${topic.name} is not a publisher, so it cannot be updated`);
    }
    return this._socket.sendValueToTopic(topic.pubuid, value, typeInfo);
  }

  /**
   * Gets the next available publisher UID.
   * @returns The next available publisher UID.
   */
  getNextPubUID() {
    const pubuid = this._currentPubUID++;
    messengerLogger.debug('Next PubUID generated', { pubuid });
    return pubuid;
  }

  /**
   * Gets the next available subscriber UID.
   * @returns The next available subscriber UID.
   */
  getNextSubUID() {
    const subuid = this._currentSubUID++;
    messengerLogger.debug('Next SubUID generated', { subuid });
    return subuid;
  }

  /**
   * Removes this messenger and its socket from their singleton maps.
   */
  releaseInstance(): void {
    for (const [key, instance] of Messenger._instances) {
      if (instance === this) {
        Messenger._instances.delete(key);
      }
    }
    this._socket.releaseInstance();
  }
}
