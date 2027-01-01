import { login } from "./login";
import type { Client } from "./connection";

export const client: Client = job => ({ signIn: channel => login(job, channel) });
