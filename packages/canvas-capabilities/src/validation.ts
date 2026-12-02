import Ajv from 'ajv';
import { localToolContracts } from './contracts.mjs';

const validator = new Ajv({ strict: false });
const validators = new Map(
  localToolContracts.map((contract) => [contract.name, validator.compile(contract.inputSchema)])
);

export const validateCanvasToolInput = (name: string, input: Record<string, unknown>) =>
  validators.get(name)?.(input);
