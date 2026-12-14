import { awsJsonRequest } from "../utils/aws.js";
import { SecretItem, ClientOptions, ParameterType } from "../types.js";

async function ssmCall(target: string, body: Record<string, unknown>, options: ClientOptions = {}): Promise<any> {
  return awsJsonRequest({
    service: "ssm",
    region: options.region,
    profile: options.profile,
    endpoint: options.endpoint,
    target: `AmazonSSM.${target}`,
    body,
  });
}

/**
 * Recursively fetch all parameters under a path prefix with automatic decryption.
 */
export async function fetchParametersByPath(
  pathPrefix: string,
  options: ClientOptions = {}
): Promise<SecretItem[]> {
  const normalizedPrefix = pathPrefix.endsWith("/") ? pathPrefix : `${pathPrefix}/`;

  const items: SecretItem[] = [];
  let nextToken: string | undefined;

  do {
    const res = await ssmCall("GetParametersByPath", {
      Path: normalizedPrefix,
      Recursive: true,
      WithDecryption: true,
      ...(nextToken ? { NextToken: nextToken } : {}),
    }, options);

    if (res.Parameters) {
      for (const p of res.Parameters) {
        if (!p.Name) continue;

        // Clean key: strip the path prefix
        const cleanKey = p.Name.startsWith(normalizedPrefix)
          ? p.Name.slice(normalizedPrefix.length).replace(/^\/+/, "")
          : p.Name;

        items.push({
          key: cleanKey,
          fullPath: p.Name,
          value: p.Value || "",
          type: (p.Type as ParameterType) || "String",
          version: p.Version,
          lastModifiedDate: p.LastModifiedDate ? new Date(p.LastModifiedDate) : undefined,
        });
      }
    }

    nextToken = res.NextToken;
  } while (nextToken);

  return items;
}

/**
 * Fetch a single parameter by full name.
 */
export async function fetchSingleParameter(
  name: string,
  options: ClientOptions = {}
): Promise<SecretItem> {
  const res = await ssmCall("GetParameter", {
    Name: name,
    WithDecryption: true,
  }, options);
  if (!res.Parameter) {
    throw new Error(`Parameter '${name}' not found.`);
  }

  const p = res.Parameter;
  const key = p.Name?.split("/").pop() || p.Name || name;

  return {
    key,
    fullPath: p.Name || name,
    value: p.Value || "",
    type: (p.Type as ParameterType) || "String",
    version: p.Version,
    lastModifiedDate: p.LastModifiedDate ? new Date(p.LastModifiedDate) : undefined,
  };
}

/**
 * Put or update a parameter in AWS SSM Parameter Store.
 */
export async function putParameter(
  name: string,
  value: string,
  type: ParameterType = "SecureString",
  options: { overwrite?: boolean; kmsKeyId?: string } & ClientOptions = {}
): Promise<number> {
  const res = await ssmCall("PutParameter", {
    Name: name,
    Value: value,
    Type: (type === "SecretsManager" || type === "File" || type === "Vault") ? "SecureString" : type,
    Overwrite: options.overwrite !== false,
    ...(options.kmsKeyId ? { KeyId: options.kmsKeyId } : {}),
  }, options);
  return res.Version || 1;
}

/**
 * Delete a parameter from SSM.
 */
export async function deleteParameter(
  name: string,
  options: ClientOptions = {}
): Promise<void> {
  await ssmCall("DeleteParameter", { Name: name }, options);
}
