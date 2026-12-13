import mongoose from 'mongoose';

const searchJobSchema = new mongoose.Schema({
  mode: { type: String, enum: ['category', 'formula', 'websites', 'google'] },
  googleProvider: { type: String, enum: ['serpapi'] },
  ownerId: String,
  ownerName: String,
  query: { type: String, required: true },
  category: { type: String, required: true, trim: true },
  country: { type: String, required() { return !['formula', 'websites', 'google'].includes(this.mode); }, default: '', trim: true },
  state: { type: String, trim: true },
  city: { type: String, default: '', trim: true },
  emailDomains: { type: [String], default: undefined },
  websiteUrls: { type: [String], default: undefined },
  strategies: { type: [String], default: undefined },
  execution: mongoose.Schema.Types.Mixed,
  bulk: mongoose.Schema.Types.Mixed,
  targetEmails: { type: Number, required: true },
  targetBasis: { type: String, enum: ['verified', 'published'] },
  webResearch: Boolean,
  scanAll: Boolean,
  expandLocations: Boolean,
  emailType: { type: String, enum: ['all', 'gmail', 'business'], default: 'all' },
  verificationRequired: Boolean,
  verifiedEmailsFound: Number,
  status: {
    type: String,
    enum: ['queued', 'searching', 'discovering', 'extracting', 'completed', 'partial', 'failed'],
    default: 'queued'
  },
  progress: {
    websitesCrawled: { type: Number, default: 0 },
    emailsExtracted: { type: Number, default: 0 },
    phase: { type: String, default: 'Queued' }
  },
  totalWebsitesFound: { type: Number, default: 0 },
  totalEmailsFound: { type: Number, default: 0 },
  uniqueEmailsFound: { type: Number, default: 0 },
  failedWebsites: { type: Number, default: 0 },
  error: { type: String, default: null },
  errorCode: String,
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  resumeRequestedAt: Date,
  removedAt: Date
}, { timestamps: true, bufferCommands: false });

searchJobSchema.index({ ownerId: 1, createdAt: -1 });

export const SearchJob = mongoose.model('SearchJob', searchJobSchema);
