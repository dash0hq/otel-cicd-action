import { jest } from "@jest/globals";
import type { Octokit } from "./github";
import { getWorkflowRun, listJobsForWorkflowRun } from "./github";

function workflowEvent(attempt: number) {
  return {
    repo: { owner: "owner", repo: "repo" },
    eventName: "workflow_run",
    payload: { workflow_run: { id: 1, run_attempt: attempt } },
  };
}

function stubOctokit() {
  const actions = {
    getWorkflowRun: jest.fn(async () => ({ data: { id: 1, run_attempt: 3 } })),
    getWorkflowRunAttempt: jest.fn(async () => ({ data: { id: 1, run_attempt: 2 } })),
    listJobsForWorkflowRun: jest.fn(),
    listJobsForWorkflowRunAttempt: jest.fn(),
  };
  const paginate = jest.fn(async (method: unknown, params: Record<string, unknown>) => [{ method, params }]);
  return { octokit: { rest: { actions }, paginate } as unknown as Octokit, actions, paginate };
}

describe("getWorkflowRun", () => {
  it("reads the latest attempt when the event belongs to a different run", async () => {
    const { octokit, actions } = stubOctokit();
    const run = await getWorkflowRun(workflowEvent(2), octokit, 42);
    expect(run.run_attempt).toBe(3);
    expect(actions.getWorkflowRun).toHaveBeenCalledWith({ owner: "owner", repo: "repo", run_id: 42 });
    expect(actions.getWorkflowRunAttempt).not.toHaveBeenCalled();
  });

  it("reads exactly the requested attempt, even when a later one exists", async () => {
    const { octokit, actions } = stubOctokit();
    const run = await getWorkflowRun(workflowEvent(2), octokit, 1);
    expect(run.run_attempt).toBe(2);
    expect(actions.getWorkflowRunAttempt).toHaveBeenCalledWith({
      owner: "owner",
      repo: "repo",
      run_id: 1,
      attempt_number: 2,
    });
    expect(actions.getWorkflowRun).not.toHaveBeenCalled();
  });
});

describe("listJobsForWorkflowRun", () => {
  it("lists the latest jobs when the event belongs to a different run", async () => {
    const { octokit, actions, paginate } = stubOctokit();
    await listJobsForWorkflowRun(workflowEvent(2), octokit, 42);
    expect(paginate).toHaveBeenCalledWith(actions.listJobsForWorkflowRun, {
      owner: "owner",
      repo: "repo",
      run_id: 42,
      filter: "latest",
      per_page: 100,
    });
  });

  it("lists the latest jobs of a rerun in smaller pages", async () => {
    const { octokit, actions, paginate } = stubOctokit();
    await listJobsForWorkflowRun(workflowEvent(2), octokit, 42, 3);
    expect(paginate).toHaveBeenCalledWith(actions.listJobsForWorkflowRun, {
      owner: "owner",
      repo: "repo",
      run_id: 42,
      filter: "latest",
      per_page: 30,
    });
  });

  it.each([
    [1, 100],
    [2, 30],
  ])("lists jobs for attempt %i in pages of %i", async (attempt, pageSize) => {
    const { octokit, actions, paginate } = stubOctokit();
    await listJobsForWorkflowRun(workflowEvent(attempt), octokit, 1);
    expect(paginate).toHaveBeenCalledWith(actions.listJobsForWorkflowRunAttempt, {
      owner: "owner",
      repo: "repo",
      run_id: 1,
      attempt_number: attempt,
      per_page: pageSize,
    });
  });
});
