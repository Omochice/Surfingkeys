import { Result } from "@praha/byethrow";
import * as v from "valibot";

import type { MessageHandler } from "./messageHandler";
import { request } from "./request";

const gistListSchema = v.array(
  v.object({
    id: v.string(),
    description: v.nullable(v.string()),
    files: v.record(v.string(), v.unknown()),
  }),
);
const createdGistSchema = v.object({ id: v.string() });
const gistCommentSchema = v.object({ body: v.string() });
// GitHub returns gist comment ids as integers (unlike the gist id, which is a
// hex string), so accept both and normalize to string for use in request URLs.
const gistCommentListSchema = v.array(v.object({ id: v.union([v.string(), v.number()]) }));

const tokenSchema = v.object({ token: v.string() });
const commentIndexSchema = v.object({ index: v.number() });
const editCommentSchema = v.object({ index: v.number(), content: v.string() });

type GistCommentResult = { status: number; content?: string; error?: string };

const Gist = (() => {
  // JSON.parse throws on a 200 response with an empty or malformed body, which would bypass the
  // failure payload each helper reports.
  const parseGist = (text: string): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  };

  async function createOrFindGist(token: string, magicWord: string): Promise<string> {
    const auth = { Authorization: "token " + token };
    const r = await request("https://api.github.com/gists", auth);
    if (Result.isFailure(r)) {
      // An empty id reports the failure.
      // Throwing would answer `{ error }` in place of the `{ gist }` payload.
      return "";
    }
    const gists = v.safeParse(gistListSchema, parseGist(r.value));
    if (!gists.success) {
      return "";
    }
    let gist = "";
    gists.output.forEach((g) => {
      if (g.description === magicWord && Object.hasOwn(g.files, magicWord)) {
        gist = g.id;
      }
    });
    if (gist !== "") {
      return gist;
    }
    const r2 = await request(
      "https://api.github.com/gists",
      auth,
      `{ "description": "${magicWord}", "public": false, "files": { "${magicWord}": { "content": "${magicWord}" } } }`,
    );
    const created = Result.isSuccess(r2)
      ? v.safeParse(createdGistSchema, parseGist(r2.value))
      : undefined;
    return created?.success ? created.output.id : "";
  }

  let cachedToken = "";
  let cachedGist = "";
  let cachedComments: string[] = [];
  const initGist = async (token: string): Promise<string> => {
    if (cachedToken === token && cachedGist !== "") {
      return cachedGist;
    }
    // Comment ids cached for the previous gist would be sent to the new gist's endpoints.
    cachedComments = [];
    cachedToken = token;
    // Keeping the old gist id during the await would let an interleaved readComment or editComment
    // query the previous gist with the new token.
    cachedGist = "";
    cachedGist = await createOrFindGist(cachedToken, "cloudboard");
    return cachedGist;
  };

  // The comment helpers resolve even when the request fails.
  // Rejecting would answer with a bare `{ error }` that lacks the shape of the success payload.
  async function newComment(text: string): Promise<string> {
    const r = await request(
      `https://api.github.com/gists/${cachedGist}/comments`,
      { Authorization: "token " + cachedToken },
      `{"body": "${encodeURIComponent(text)}"}`,
    );
    return Result.isSuccess(r) ? r.value : "";
  }
  async function fetchComment(cid: string): Promise<GistCommentResult> {
    const r = await request(`https://api.github.com/gists/${cachedGist}/comments/${cid}`, {
      Authorization: "token " + cachedToken,
    });
    if (Result.isFailure(r)) {
      return { status: 1, error: String(r.error.cause) };
    }
    const comment = v.safeParse(gistCommentSchema, parseGist(r.value));
    if (!comment.success) {
      return { status: 1, error: "malformed gist comment response" };
    }
    // The comment body is user-editable, so a stray "%" makes decodeURIComponent throw.
    // Letting that escape would drop the `status` every other malformed response reports.
    let content: string;
    try {
      content = decodeURIComponent(comment.output.body);
    } catch {
      return { status: 1, error: "malformed gist comment response" };
    }
    return { status: 0, content };
  }
  async function listComment(): Promise<
    { ok: true; comments: string[] } | { ok: false; error: string }
  > {
    const r = await request(`https://api.github.com/gists/${cachedGist}/comments`, {
      Authorization: "token " + cachedToken,
    });
    if (Result.isFailure(r)) {
      return { ok: false, error: String(r.error.cause) };
    }
    const comments = v.safeParse(gistCommentListSchema, parseGist(r.value));
    if (!comments.success) {
      return { ok: false, error: "malformed gist comment list response" };
    }
    cachedComments = comments.output.map((c) => String(c.id));
    return { ok: true, comments: cachedComments };
  }
  async function writeComment(cid: string, clip: string): Promise<string> {
    const r = await request(
      `https://api.github.com/gists/${cachedGist}/comments/${cid}`,
      { Authorization: "token " + cachedToken },
      `{"body": "${encodeURIComponent(clip)}"}`,
    );
    return Result.isSuccess(r) ? r.value : "";
  }
  const readComment = async (commentNumber: number): Promise<GistCommentResult> => {
    if (cachedGist === "") {
      return { status: 1, content: "Please call initGist first!" };
    }
    const cached = cachedComments[commentNumber];
    if (cached !== undefined) {
      return fetchComment(cached);
    }
    const listed = await listComment();
    if (!listed.ok) {
      return { status: 1, error: listed.error };
    }
    const fresh = listed.comments[commentNumber];
    if (fresh !== undefined) {
      return fetchComment(fresh);
    }
    return { status: 1, content: "Register not exists!" };
  };
  const editComment = async (
    commentNumber: number,
    clip: string,
  ): Promise<string | GistCommentResult> => {
    if (cachedGist === "") {
      return { status: 1, content: "Please call initGist first!" };
    }
    const cached = cachedComments[commentNumber];
    if (cached !== undefined) {
      return writeComment(cached, clip);
    }
    const listed = await listComment();
    if (!listed.ok) {
      return { status: 1, error: listed.error };
    }
    const fresh = listed.comments[commentNumber];
    if (fresh !== undefined) {
      return writeComment(fresh, clip);
    }
    let toCreate = commentNumber - listed.comments.length + 1;
    while (toCreate > 1) {
      await newComment(".");
      toCreate--;
    }
    return newComment(clip);
  };

  return { initGist, readComment, editComment };
})();

/** Builds the message handlers that keep clipboard registers in the comments of a GitHub gist. */
export function createGistHandlers(): Record<string, MessageHandler> {
  return {
    initGist: async (message: unknown) => {
      const { token } = v.parse(tokenSchema, message);
      return { gist: await Gist.initGist(token) };
    },
    readComment: (message: unknown) => {
      const { index } = v.parse(commentIndexSchema, message);
      return Gist.readComment(index);
    },
    editComment: async (message: unknown) => {
      const { index, content } = v.parse(editCommentSchema, message);
      return { gistResp: await Gist.editComment(index, content) };
    },
  };
}
