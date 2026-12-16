import { z } from "zod";
import { shortTextSchema } from "./common";
import { requiredId } from "./fields";

const MAX_FAMILY_NAME = 80;

export const createFamilySchema = z.object({ name: shortTextSchema(MAX_FAMILY_NAME) });

export const updateFamilySchema = z.object({
  familyId: requiredId,
  name: shortTextSchema(MAX_FAMILY_NAME),
});

export const deleteFamilySchema = z.object({ familyId: requiredId });
