import type { components } from "@octokit/openapi-types";
import { context, SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { ATTR_ERROR_TYPE } from "@opentelemetry/semantic-conventions";
import { traceWorkflowRun } from "./workflow";

function fakeWorkflowRun(overrides: Partial<components["schemas"]["workflow-run"]>) {
  return {
    name: "Test workflow",
    status: "completed",
    conclusion: "success",
    created_at: "2026-01-01T00:00:00Z",
    run_started_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:01:00Z",
    pull_requests: [],
    ...overrides,
  } as unknown as components["schemas"]["workflow-run"];
}

function fakeJob(name: string, startedAt: string) {
  return {
    id: 1,
    name,
    status: "completed",
    conclusion: "success",
    labels: [],
    steps: [],
    created_at: "2026-01-01T00:00:00Z",
    started_at: startedAt,
    completed_at: "2026-01-01T00:01:00Z",
  } as unknown as components["schemas"]["job"];
}

describe("traceWorkflowRun", () => {
  const exporter = new InMemorySpanExporter();
  let provider: BasicTracerProvider;

  beforeAll(() => {
    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });
    trace.setGlobalTracerProvider(provider);
  });

  afterEach(() => {
    exporter.reset();
  });

  afterAll(async () => {
    await provider.shutdown();
    trace.disable();
    context.disable();
  });

  it("ends the Queued span at the earliest job start time", () => {
    // Jobs are deliberately not ordered by start time: the API does not guarantee it
    const jobs = [fakeJob("late job", "2026-01-01T00:00:10Z"), fakeJob("early job", "2026-01-01T00:00:04Z")];

    traceWorkflowRun(fakeWorkflowRun({}), jobs, {}, {});

    const queued = exporter.getFinishedSpans().find((span) => span.name === "Queued");
    expect(queued).toBeDefined();
    expect(queued?.startTime[0]).toBe(Date.parse("2026-01-01T00:00:00Z") / 1000);
    expect(queued?.endTime[0]).toBe(Date.parse("2026-01-01T00:00:04Z") / 1000);
  });

  it("does not end the Queued span before the workflow run start", () => {
    // Seen on re-run attempts: a job reported as started before the run itself
    const jobs = [fakeJob("early job", "2025-12-31T23:59:00Z")];

    traceWorkflowRun(fakeWorkflowRun({}), jobs, {}, {});

    const queued = exporter.getFinishedSpans().find((span) => span.name === "Queued");
    expect(queued?.endTime[0]).toBe(Date.parse("2026-01-01T00:00:00Z") / 1000);
  });

  it("gives the pipeline run span kind SERVER and its task runs kind INTERNAL", () => {
    const job = {
      ...fakeJob("a job", "2026-01-01T00:00:04Z"),
      steps: [
        {
          name: "a step",
          status: "completed",
          conclusion: "success",
          number: 1,
          started_at: "2026-01-01T00:00:04Z",
          completed_at: "2026-01-01T00:00:05Z",
        },
      ],
    } as unknown as components["schemas"]["job"];

    traceWorkflowRun(fakeWorkflowRun({}), [job], {}, {});

    const spans = exporter.getFinishedSpans();
    const byName = (name: string) => spans.find((span) => span.name === name);

    expect(byName("Test workflow")?.kind).toBe(SpanKind.SERVER);
    expect(byName("a job")?.kind).toBe(SpanKind.INTERNAL);
    expect(byName("a step")?.kind).toBe(SpanKind.INTERNAL);
  });

  it("does not create a Queued span when there are no jobs", () => {
    traceWorkflowRun(fakeWorkflowRun({}), [], {}, {});

    expect(exporter.getFinishedSpans().find((span) => span.name === "Queued")).toBeUndefined();
  });

  describe("error classification", () => {
    const failedJob = {
      ...fakeJob("a job", "2026-01-01T00:00:04Z"),
      conclusion: "failure",
    } as components["schemas"]["job"];
    const classification = { type: "flaky_test", description: "Test suite failed on a known flaky test" };

    function spanNamed(name: string) {
      return exporter.getFinishedSpans().find((span) => span.name === name);
    }

    it("records the classification on the pipeline run span of a failed run", () => {
      traceWorkflowRun(fakeWorkflowRun({ conclusion: "failure" }), [failedJob], {}, {}, classification);

      const run = spanNamed("Test workflow");
      expect(run?.status).toEqual({ code: SpanStatusCode.ERROR, message: classification.description });
      expect(run?.attributes[ATTR_ERROR_TYPE]).toBe("flaky_test");

      const job = spanNamed("a job");
      expect(job?.status).toEqual({ code: SpanStatusCode.ERROR });
      expect(job?.attributes[ATTR_ERROR_TYPE]).toBe("failure");
    });

    it("records the conclusion on the pipeline run span of a failed run without a classification", () => {
      traceWorkflowRun(fakeWorkflowRun({ conclusion: "timed_out" }), [], {}, {});

      const run = spanNamed("Test workflow");
      expect(run?.status).toEqual({ code: SpanStatusCode.ERROR });
      expect(run?.attributes[ATTR_ERROR_TYPE]).toBe("timed_out");
    });

    it("treats an empty classification as not set", () => {
      traceWorkflowRun(fakeWorkflowRun({ conclusion: "failure" }), [], {}, {}, { type: "", description: "" });

      const run = spanNamed("Test workflow");
      expect(run?.status).toEqual({ code: SpanStatusCode.ERROR });
      expect(run?.attributes[ATTR_ERROR_TYPE]).toBe("failure");
    });

    it("ignores the classification when the run did not fail", () => {
      traceWorkflowRun(fakeWorkflowRun({ conclusion: "success" }), [], {}, {}, classification);

      const run = spanNamed("Test workflow");
      expect(run?.status).toEqual({ code: SpanStatusCode.UNSET });
      expect(run?.attributes[ATTR_ERROR_TYPE]).toBeUndefined();
    });
  });
});
