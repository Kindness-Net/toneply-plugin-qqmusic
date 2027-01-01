import { discovery } from "./discovery";
import { cloud } from "./cloud";
import { stream, lyrics } from "./media";
import { login } from "./login";
import type { Client } from "./connection";

export const client: Client = job => ({
  ...cloud(job),
  ...discovery(job),
  signIn: channel => login(job, channel),
  stream: params => stream(job, params),
  lyrics: params => lyrics(job, params),
});
