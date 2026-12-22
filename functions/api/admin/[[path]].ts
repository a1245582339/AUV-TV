import { type AuthRuntimeEnv, handleAdminApiRequest } from '../../../shared/authEdgeCore';

interface PagesContext {
  request: Request;
  env: AuthRuntimeEnv;
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  return handleAdminApiRequest(context.request, context.env?.DB, context.env || {});
};
