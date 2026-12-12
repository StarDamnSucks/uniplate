import { authHandlers } from "./auth";
import { userHandlers } from "./user";
import { roleHandlers } from "./role";
import { deptHandlers } from "./dept";
import { menuHandlers } from "./menu";
import { logHandlers } from "./log";

export const handlers = [
  ...authHandlers,
  ...userHandlers,
  ...roleHandlers,
  ...deptHandlers,
  ...menuHandlers,
  ...logHandlers,
];
