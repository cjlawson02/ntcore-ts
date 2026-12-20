import { z } from 'zod';

import { finiteNumSchema, integerSchema } from './schemas.js';

import type {
  typeStringSchema,
  announceMessageSchema,
  msgPackSchema,
  msgPackValueSchema,
  propertiesMessageSchema,
  publishMessageSchema,
  setPropertiesMessageSchema,
  subscribeMessageSchema,
  subscriptionOptionsSchema,
  topicPropertiesSchema,
  unannounceMessageSchema,
  unpublishMessageSchema,
  unsubscribeMessageSchema,
  typeNumSchema,
} from './schemas.js';

// Hoisted so validateData doesn't build a new schema on every value update.
const booleanSchema = z.boolean();
const stringSchema = z.string();
const booleanArraySchema = z.array(booleanSchema);
const finiteNumArraySchema = z.array(finiteNumSchema);
const integerArraySchema = z.array(integerSchema);
const stringArraySchema = z.array(stringSchema);

export type TypeString = z.infer<typeof typeStringSchema>;
export type TypeNum = z.infer<typeof typeNumSchema>;
export type NetworkTablesTypeInfo = [TypeNum, TypeString];

export type PublishMessage = z.infer<typeof publishMessageSchema>;
export type UnpublishMessage = z.infer<typeof unpublishMessageSchema>;
export type SetPropertiesMessage = z.infer<typeof setPropertiesMessageSchema>;
export type SubscribeMessage = z.infer<typeof subscribeMessageSchema>;
export type SubscribeOptions = z.infer<typeof subscriptionOptionsSchema> & {
  /**
   * If true, invoke the callback once with the current value after registering.
   * This is a client-side option and is not sent to the NT server.
   */
  immediateNotify?: boolean;
};
export type UnsubscribeMessage = z.infer<typeof unsubscribeMessageSchema>;
export type AnnounceMessage = z.infer<typeof announceMessageSchema>;
export type UnannounceMessage = z.infer<typeof unannounceMessageSchema>;
export type PropertiesMessage = z.infer<typeof propertiesMessageSchema>;

export type Message =
  | PublishMessage
  | UnpublishMessage
  | SetPropertiesMessage
  | SubscribeMessage
  | UnsubscribeMessage
  | AnnounceMessage
  | UnannounceMessage
  | PropertiesMessage;

export type PublishMessageParams = PublishMessage['params'];
export type UnpublishMessageParams = UnpublishMessage['params'];
export type SetPropertiesMessageParams = SetPropertiesMessage['params'];
export type SubscribeMessageParams = SubscribeMessage['params'];
export type UnsubscribeMessageParams = UnsubscribeMessage['params'];
export type AnnounceMessageParams = AnnounceMessage['params'];
export type UnannounceMessageParams = UnannounceMessage['params'];
export type PropertiesMessageParams = PropertiesMessage['params'];

export type NetworkTablesTypes = z.infer<typeof msgPackValueSchema>;
export type BinaryMessage = z.infer<typeof msgPackSchema>;
/**
 * Properties a client can set when publishing a topic or calling `setProperties`.
 *
 * Received properties keep unknown keys (see `topicPropertiesSchema`), but this input type lists only the
 * spec-defined keys so that misspellings such as `retaind` fail to compile.
 */
/**
 * A topic value as handed to subscribers and returned by `getValue()`. Every subscriber of a topic receives the same
 * object, so arrays and decoded objects are read-only all the way down. `Uint8Array` (raw) values are left as is.
 */
export type ReadonlyValue<T> = T extends Uint8Array
  ? T
  : T extends readonly (infer U)[]
    ? readonly ReadonlyValue<U>[]
    : T extends (...args: never[]) => unknown
      ? T
      : T extends object
        ? { readonly [K in keyof T]: ReadonlyValue<T[K]> }
        : T;

export type TopicProperties = Pick<z.infer<typeof topicPropertiesSchema>, 'persistent' | 'retained' | 'cached'>;

function describeRejectedValue(value: unknown): string {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint' ||
    value == null
  ) {
    return String(value);
  }
  const serialized = JSON.stringify(value);
  return serialized ?? Object.prototype.toString.call(value);
}

export class NetworkTablesTypeInfos {
  static readonly kBoolean: NetworkTablesTypeInfo = [0, 'boolean'];
  static readonly kDouble: NetworkTablesTypeInfo = [1, 'double'];
  static readonly kInteger: NetworkTablesTypeInfo = [2, 'int'];
  static readonly kFloat: NetworkTablesTypeInfo = [3, 'float'];
  static readonly kString: NetworkTablesTypeInfo = [4, 'string'];
  static readonly kJson = [4, 'json'] as const satisfies NetworkTablesTypeInfo;
  static readonly kUint8Array: NetworkTablesTypeInfo = [5, 'raw'];
  static readonly kRPC: NetworkTablesTypeInfo = [5, 'rpc'];
  static readonly kMsgpack: NetworkTablesTypeInfo = [5, 'msgpack'];
  static readonly kProtobuf: NetworkTablesTypeInfo = [5, 'protobuf'];
  /** Type info for struct schema topics (/.schema/struct:TypeName). Wire type 5 (raw bytes), type string 'structschema'. */
  static readonly kStructSchema: NetworkTablesTypeInfo = [5, 'structschema'];
  static readonly kBooleanArray: NetworkTablesTypeInfo = [16, 'boolean[]'];
  static readonly kDoubleArray: NetworkTablesTypeInfo = [17, 'double[]'];
  static readonly kIntegerArray: NetworkTablesTypeInfo = [18, 'int[]'];
  static readonly kFloatArray: NetworkTablesTypeInfo = [19, 'float[]'];
  static readonly kStringArray: NetworkTablesTypeInfo = [20, 'string[]'];

  /**
   * Validates and parses a value based on the expected NetworkTables type information.
   * @param expectedTypeInfo - The expected type information from `NetworkTablesTypeInfo`.
   * @param value - The value to validate and parse.
   * @returns The parsed value, matching the expected type.
   * @throws Will throw an error if the value does not match the expected type or if parsing fails.
   */
  static validateData(expectedTypeInfo: NetworkTablesTypeInfo, value: NetworkTablesTypes): NetworkTablesTypes {
    switch (expectedTypeInfo) {
      // 0
      case NetworkTablesTypeInfos.kBoolean:
        return booleanSchema.parse(value);
      // 1
      case NetworkTablesTypeInfos.kDouble:
        return finiteNumSchema.parse(value);
      // 2
      case NetworkTablesTypeInfos.kInteger:
        return integerSchema.parse(value);
      // 3
      case NetworkTablesTypeInfos.kFloat:
        return finiteNumSchema.parse(value);
      // 4
      case NetworkTablesTypeInfos.kString:
        return stringSchema.parse(value);
      case NetworkTablesTypeInfos.kJson: {
        const parsedString = stringSchema.parse(value);
        const parsedJson = JSON.parse(parsedString);
        if (typeof parsedJson === 'object' && parsedJson !== null) {
          return parsedString;
        } else {
          throw new Error(`Bad JSON value: ${describeRejectedValue(value)}`);
        }
      }
      // 5
      case NetworkTablesTypeInfos.kUint8Array:
        if (value instanceof Uint8Array) {
          return value;
        } else {
          throw new Error(`Invalid Uint8Array value: ${describeRejectedValue(value)}`);
        }
      case NetworkTablesTypeInfos.kRPC:
        if (value instanceof Uint8Array) {
          return value;
        } else {
          throw new Error(`Invalid RPC value: ${describeRejectedValue(value)}`);
        }
      case NetworkTablesTypeInfos.kMsgpack:
        if (value instanceof Uint8Array) {
          return value;
        } else {
          throw new Error(`Invalid Msgpack value: ${describeRejectedValue(value)}`);
        }
      case NetworkTablesTypeInfos.kProtobuf:
        if (value instanceof Uint8Array) {
          return value;
        } else {
          throw new Error(`Invalid Protobuf value: ${describeRejectedValue(value)}`);
        }
      case NetworkTablesTypeInfos.kStructSchema:
        if (value instanceof Uint8Array) {
          return value;
        } else {
          throw new Error(`Invalid struct schema value: ${describeRejectedValue(value)}`);
        }
      // 16
      case NetworkTablesTypeInfos.kBooleanArray:
        return booleanArraySchema.parse(value);
      // 17
      case NetworkTablesTypeInfos.kDoubleArray:
        return finiteNumArraySchema.parse(value);
      // 18
      case NetworkTablesTypeInfos.kIntegerArray:
        return integerArraySchema.parse(value);
      // 19
      case NetworkTablesTypeInfos.kFloatArray:
        return finiteNumArraySchema.parse(value);
      // 20
      case NetworkTablesTypeInfos.kStringArray:
        return stringArraySchema.parse(value);

      default: {
        // Type num 5: struct topics store full type in typeInfo (e.g. struct:Pose2d) for topic
        // reuse/type identity, so we see struct: here. Protobuf topics use kProtobuf [5, 'protobuf']
        // only; proto:MessageName is used in announce/decoding, not as topic typeInfo.
        const typeString = expectedTypeInfo[1];
        if (typeString.startsWith('struct:')) {
          if (value instanceof Uint8Array) return value;
          throw new Error(`Invalid struct value: expected Uint8Array`);
        }
        throw new Error(`Invalid type info: ${describeRejectedValue(expectedTypeInfo)}`);
      }
    }
  }
}

export interface BinaryMessageData {
  topicId: number;
  serverTime: number;
  typeNum: TypeNum;
  value: NetworkTablesTypes;
}
