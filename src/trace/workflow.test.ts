import type { components } from "@octokit/openapi-types";
import { context, SpanKind, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { BasicTracerProvider, BatchSpanProcessor, InMemorySpanExporter } from "@opentelemetry/sdk-trace-base";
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
  const flush = () => provider.forceFlush();

  beforeAll(() => {
    const contextManager = new AsyncLocalStorageContextManager();
    contextManager.enable();
    context.setGlobalContextManager(contextManager);

    provider = new BasicTracerProvider({ spanProcessors: [new BatchSpanProcessor(exporter)] });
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

  it("keeps the root and every job and step across multiple export batches", async () => {
    const startedAt = "2026-01-01T00:00:04Z";
    const jobs = Array.from({ length: 250 }, (_, id) => ({
      ...fakeJob(`job ${id}`, startedAt),
      id,
      steps: Array.from({ length: 19 }, (_, number) => ({
        name: `step ${number}`,
        number,
        status: "completed" as const,
        conclusion: "success",
        started_at: startedAt,
        completed_at: "2026-01-01T00:00:05Z",
      })),
    }));
    const traceId = await traceWorkflowRun(fakeWorkflowRun({}), jobs, {}, {}, flush);
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(5002);
    expect(spans.every((span) => span.spanContext().traceId === traceId)).toBe(true);
    expect(spans.filter((span) => !span.parentSpanContext).map((span) => span.name)).toEqual(["Test workflow"]);
  });

  it("ends the Queued span at the earliest job start time", async () => {
    // Jobs are deliberately not ordered by start time: the API does not guarantee it
    const jobs = [fakeJob("late job", "2026-01-01T00:00:10Z"), fakeJob("early job", "2026-01-01T00:00:04Z")];

    await traceWorkflowRun(fakeWorkflowRun({}), jobs, {}, {}, flush);

    const queued = exporter.getFinishedSpans().find((span) => span.name === "Queued");
    expect(queued).toBeDefined();
    expect(queued?.startTime[0]).toBe(Date.parse("2026-01-01T00:00:00Z") / 1000);
    expect(queued?.endTime[0]).toBe(Date.parse("2026-01-01T00:00:04Z") / 1000);
  });

  it("does not end the Queued span before the workflow run start", async () => {
    // Seen on re-run attempts: a job reported as started before the run itself
    const jobs = [fakeJob("early job", "2025-12-31T23:59:00Z")];

    await traceWorkflowRun(fakeWorkflowRun({}), jobs, {}, {}, flush);

    const queued = exporter.getFinishedSpans().find((span) => span.name === "Queued");
    expect(queued?.endTime[0]).toBe(Date.parse("2026-01-01T00:00:00Z") / 1000);
  });

  it("gives the pipeline run span kind SERVER and its task runs kind INTERNAL", async () => {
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

    await traceWorkflowRun(fakeWorkflowRun({}), [job], {}, {}, flush);

    const spans = exporter.getFinishedSpans();
    const byName = (name: string) => spans.find((span) => span.name === name);

    expect(byName("Test workflow")?.kind).toBe(SpanKind.SERVER);
    expect(byName("a job")?.kind).toBe(SpanKind.INTERNAL);
    expect(byName("a step")?.kind).toBe(SpanKind.INTERNAL);
  });

  it("does not create a Queued span when there are no jobs", async () => {
    await traceWorkflowRun(fakeWorkflowRun({}), [], {}, {}, flush);

    expect(exporter.getFinishedSpans().find((span) => span.name === "Queued")).toBeUndefined();
  });
});
