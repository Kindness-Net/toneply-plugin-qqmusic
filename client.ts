import { stream, lyrics } from "./media";
import { login } from "./login";
import type { Client } from "./connection";

export const client: Client = job => ({
  signIn: channel => login(job, channel),
  stream: params => stream(job, params),
  lyrics: params => lyrics(job, params),
});
