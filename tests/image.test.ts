import { act, createElement } from "react";
import { type Root, createRoot } from "react-dom/client";

import axios, { type AxiosResponse } from "axios";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { parseHTML } from "linkedom";

import { useImage } from "../src/image";

function deferred() {
  let resolve!: (response: AxiosResponse) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<AxiosResponse>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("useImage request lifecycle", () => {
  const dom = parseHTML("<html><body></body></html>");
  const originalWindow = globalThis.window;
  const originalDocument = globalThis.document;
  const actEnvironment = globalThis as typeof globalThis & {
    IS_REACT_ACT_ENVIRONMENT?: boolean;
  };
  const originalActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  let root: Root | null;
  let container: HTMLElement;
  let requests: Map<string, ReturnType<typeof deferred>>;
  let sequence: number;
  let createUrl: ReturnType<typeof spyOn<typeof URL, "createObjectURL">>;
  let revokeUrl: ReturnType<typeof spyOn<typeof URL, "revokeObjectURL">>;
  let get: ReturnType<typeof spyOn<typeof axios, "get">>;
  let log: ReturnType<typeof spyOn<typeof console, "error">>;

  function Probe({ src }: { src: string }) {
    return createElement("span", null, useImage({ src }) ?? "empty");
  }

  async function render(src: string) {
    await act(async () => root!.render(createElement(Probe, { src })));
  }

  async function succeed(src: string) {
    await act(async () => {
      requests.get(src)!.resolve({ data: new Blob([src]) } as AxiosResponse);
    });
  }

  async function fail(src: string) {
    await act(async () => requests.get(src)!.reject(new Error("network failure")));
  }

  async function unmount() {
    await act(async () => root?.unmount());
    root = null;
  }

  beforeAll(() => {
    Object.assign(globalThis, { window: dom.window, document: dom.document });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterAll(() => {
    Object.assign(globalThis, { window: originalWindow, document: originalDocument });
    actEnvironment.IS_REACT_ACT_ENVIRONMENT = originalActEnvironment;
  });

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    requests = new Map();
    sequence = 0;
    get = spyOn(axios, "get").mockImplementation(<_T, R>(src: string): Promise<R> => {
      const request = deferred();
      requests.set(src, request);
      return request.promise as Promise<R>;
    });
    createUrl = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:${++sequence}`);
    revokeUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
    log = spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    await unmount();
    container.remove();
    get.mockRestore();
    createUrl.mockRestore();
    revokeUrl.mockRestore();
    log.mockRestore();
  });

  test("ignores a stale success that arrives after the current image", async () => {
    await render("A");
    await render("B");
    await succeed("B");
    expect(container.textContent).toBe("blob:1");
    await succeed("A");
    expect(container.textContent).toBe("blob:1");
    expect(createUrl).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(get.mock.calls[1]?.[1]?.signal?.aborted).toBe(false);
  });

  test("ignores a stale failure after the current image succeeds", async () => {
    await render("A");
    await render("B");
    await succeed("B");
    await fail("A");
    expect(container.textContent).toBe("blob:1");
    expect(log).not.toHaveBeenCalled();
  });

  test("does not allocate an object URL when a request completes after unmount", async () => {
    await render("A");
    await unmount();
    await succeed("A");
    expect(createUrl).not.toHaveBeenCalled();
    expect(get.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  });

  test("clears and revokes the previous image when src changes or becomes empty", async () => {
    await render("A");
    await succeed("A");
    await render("B");
    expect(revokeUrl).toHaveBeenCalledWith("blob:1");
    expect(container.textContent).toBe("empty");
    await succeed("B");
    await render("");
    expect(revokeUrl).toHaveBeenCalledWith("blob:2");
    expect(container.textContent).toBe("empty");
  });

  test("revokes the current object URL on unmount", async () => {
    await render("A");
    await succeed("A");
    await unmount();
    expect(revokeUrl).toHaveBeenCalledTimes(1);
    expect(revokeUrl).toHaveBeenCalledWith("blob:1");
  });

  test("returns null and reports a current-request failure", async () => {
    await render("A");
    await fail("A");
    expect(container.textContent).toBe("empty");
    expect(log).toHaveBeenCalledTimes(1);
  });
});
