import type { Agent } from "node:https";
import { credentials } from "@grpc/grpc-js";
import { jest } from "@jest/globals";
import type { Attributes } from "@opentelemetry/api";
import type { BasicTracerProvider, ReadableSpan } from "@opentelemetry/sdk-trace-base";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { ATTR_SERVICE_INSTANCE_ID, ATTR_SERVICE_NAMESPACE } from "@opentelemetry/semantic-conventions/incubating";
import { createTracerProvider, flushThreshold, stringToRecord } from "./tracer";

describe("createTracerProvider", () => {
  let provider: BasicTracerProvider;
  const attributes: Attributes = {
    [ATTR_SERVICE_NAME]: "workflow-name",
    [ATTR_SERVICE_VERSION]: "head-sha",
    [ATTR_SERVICE_INSTANCE_ID]: "test/repo/1/1/1",
    [ATTR_SERVICE_NAMESPACE]: "test/repo",
    "extra.attribute": "1",
  };

  afterEach(() => {
    jest.restoreAllMocks();
    return provider.shutdown();
  });

  it("has resource attributes", () => {
    provider = createTracerProvider("localhost", "test=foo", attributes);

    const span = provider.getTracer("test").startSpan("test");
    const resource = (span as unknown as ReadableSpan).resource;

    expect(resource.attributes[ATTR_SERVICE_NAME]).toEqual(attributes[ATTR_SERVICE_NAME]);
    expect(resource.attributes[ATTR_SERVICE_VERSION]).toEqual(attributes[ATTR_SERVICE_VERSION]);
    expect(resource.attributes[ATTR_SERVICE_INSTANCE_ID]).toEqual(attributes[ATTR_SERVICE_INSTANCE_ID]);
    expect(resource.attributes[ATTR_SERVICE_NAMESPACE]).toEqual(attributes[ATTR_SERVICE_NAMESPACE]);
    expect(resource.attributes["extra.attribute"]).toEqual(attributes["extra.attribute"]);
  });

  it("supports https", () => {
    provider = createTracerProvider("https://localhost", "test=foo", attributes);
  });

  it("supports http", () => {
    provider = createTracerProvider("http://localhost", "test=foo", attributes);
  });

  it("can disable TLS certificate verification for HTTP", async () => {
    provider = createTracerProvider("https://localhost", "test=foo", attributes, true);

    // The httpAgentOptions are only applied when the exporter lazily creates its agent,
    // so pull the agent factory out of the exporter and invoke it.
    const exporterInternals = (
      provider as unknown as {
        _activeSpanProcessor: {
          _spanProcessors: {
            _exporter: {
              _delegate: {
                _transport: { _transport: { _parameters: { agentFactory: (protocol: string) => Promise<Agent> } } };
              };
            };
          }[];
        };
      }
    )._activeSpanProcessor._spanProcessors[0]._exporter._delegate;
    const agent = await exporterInternals._transport._transport._parameters.agentFactory("https:");

    expect(agent.options.rejectUnauthorized).toBe(false);
  });

  it("can disable TLS certificate verification for gRPC", () => {
    const createSsl = jest.spyOn(credentials, "createSsl");

    provider = createTracerProvider("grpc://localhost", "test=foo", attributes, true);

    expect(createSsl).toHaveBeenCalledWith(undefined, undefined, undefined, {
      rejectUnauthorized: false,
    });
  });
});

describe("stringToRecord", () => {
  it("should parse no header", () => {
    const headers = stringToRecord("");
    expect(headers).toEqual({});
  });

  it("should parse one header", () => {
    const headers = stringToRecord("aaa=bbb");
    expect(headers).toEqual({ aaa: "bbb" });
  });

  it("should parse multiple headers", () => {
    const headers = stringToRecord("aaa=bbb,ccc=ddd");
    expect(headers).toEqual({ aaa: "bbb", ccc: "ddd" });
  });

  it("should parse base64 encoded header with =", () => {
    const headers = stringToRecord("aaa=bnVsbA==");
    expect(headers).toEqual({ aaa: "bnVsbA==" });
  });
});

describe("flushThreshold", () => {
  afterEach(() => {
    Reflect.deleteProperty(process.env, "OTEL_BSP_MAX_QUEUE_SIZE");
    Reflect.deleteProperty(process.env, "OTEL_BSP_MAX_EXPORT_BATCH_SIZE");
  });

  it("stays below the default export batch size", () => {
    expect(flushThreshold()).toBe(500);
  });

  it("follows a smaller queue or export batch size from the environment", () => {
    process.env["OTEL_BSP_MAX_QUEUE_SIZE"] = "256";
    expect(flushThreshold()).toBe(255);
    process.env["OTEL_BSP_MAX_EXPORT_BATCH_SIZE"] = "100";
    expect(flushThreshold()).toBe(99);
  });

  it("ignores invalid values", () => {
    process.env["OTEL_BSP_MAX_QUEUE_SIZE"] = "nope";
    expect(flushThreshold()).toBe(500);
  });
});
