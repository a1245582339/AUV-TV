import { type AuthRuntimeEnv, handleAccessStatusRequest } from '../../../shared/authEdgeCore';

interface PagesContext {
  request: Request;
  env: AuthRuntimeEnv;
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  return handleAccessStatusRequest(context.request, context.env?.DB, context.env || {});
};
