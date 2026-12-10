import Ajv from 'ajv/dist/2020.js';
import { executionToolContracts } from './contracts.mjs';

const validator = new Ajv({ strict: false });
const validators = new Map(
  executionToolContracts.map((contract) => [contract.name, validator.compile(contract.inputSchema)])
);

export const getCanvasToolValidator = (name: string) => validators.get(name);

export const validateCanvasToolInput = (name: string, input: Record<string, unknown>) =>
  validators.get(name)?.(input);
