import { createApiClient } from "@tishu/shared";

export const api = createApiClient((url, init) => fetch(url, init));
