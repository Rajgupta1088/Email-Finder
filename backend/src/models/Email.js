import mongoose from 'mongoose';
import { verificationStates } from '../services/emailVerification.js';

const sourceReferenceSchema = new mongoose.Schema({
  sourceUrl: { type: String, required: true },
  searchJobId: { type: mongoose.Schema.Types.ObjectId, ref: 'SearchJob', required: true },
  searchLocation: { country: String, state: String, city: String },
  discoveredAt: { type: Date, default: Date.now }
}, { _id: false });

const verificationSchema = new mongoose.Schema({
  status: { type: String, enum: verificationStates, required: true },
  provider: { type: String, required: true },
  detail: String,
  domainValidated: Boolean,
  checkedAt: { type: Date, required: true }
}, { _id: false });

const emailSchema = new mongoose.Schema({
  email: { type: String, required: true, trim: true },
  normalizedEmail: { type: String, required: true, lowercase: true, trim: true },
  ownerId: String,
  ownerName: String,
  emailType: { type: String, enum: ['gmail', 'business', 'other'], required: true },
  sourceUrl: { type: String, required: true },
  category: { type: String, required: true },
  country: { type: String, default: '' },
  state: String,
  city: { type: String, default: '' },
  searchJobId: { type: mongoose.Schema.Types.ObjectId, ref: 'SearchJob', required: true },
  sourceReferences: { type: [sourceReferenceSchema], default: [] },
  bulkBatch: Number,
  verification: verificationSchema,
  searchJobIds: [{ type: mongoose.Schema.Types.ObjectId, ref: 'SearchJob' }],
  discoveredAt: { type: Date, default: Date.now }
}, { timestamps: true, bufferCommands: false });

emailSchema.index({ ownerId: 1, normalizedEmail: 1 }, { unique: true });
emailSchema.index({ searchJobIds: 1, discoveredAt: -1 });
emailSchema.index({ searchJobId: 1, bulkBatch: 1 }, { partialFilterExpression: { bulkBatch: { $exists: true } } });
emailSchema.index({ discoveredAt: -1 });

export const Email = mongoose.model('Email', emailSchema);
