import { discovery } from "./discovery";
import { cloud } from "./cloud";
import { stream, lyrics } from "./media";
import { login } from "./login";
import type { Connection, Actions } from "./connection";

export const client = (job: Connection): Required<Actions> => ({
  ...cloud(job),
  ...discovery(job),
  signIn: channel => login(job, channel),
  stream: params => stream(job, params),
  lyrics: params => lyrics(job, params),
});
