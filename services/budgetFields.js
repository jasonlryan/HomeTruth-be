const validateLocation = (location) => {
  if (!location || typeof location !== 'string') {
    return { isValid: false, error: 'Location must be a text string' };
  }
  const trimmed = location.trim();
  if (trimmed.length < 2) {
    return { isValid: false, error: 'Location must be at least 2 characters long' };
  }
  if (trimmed.length > 200) {
    return { isValid: false, error: 'Location must be less than 200 characters' };
  }

  // Check if it contains question words or financial terms that suggest it's not a location
  const lowerLocation = trimmed.toLowerCase();
  const invalidTerms = ['what', 'about', 'monthly', 'expenses', 'income', 'salary', 'budget', 'payment', 'cost', 'price', 'how much', 'how many'];
  if (invalidTerms.some(term => lowerLocation.includes(term))) {
    return { isValid: false, error: 'Please provide a UK location (town/city and county), not a question about finances. For example: "London, Greater London" or "Manchester, Greater Manchester"' };
  }

  // Check if it looks like a proper location (contains letters and possibly commas)
  if (!/[a-zA-Z]/.test(trimmed)) {
    return { isValid: false, error: 'Location must contain letters. Please provide a UK town/city and county' };
  }

  return { isValid: true, error: null };
};

const validateIncome = (income) => {
  const num = parseFloat(income);
  if (isNaN(num)) {
    return { isValid: false, error: 'Income must be a valid number' };
  }
  if (num < 0) {
    return { isValid: false, error: 'Income cannot be negative' };
  }
  if (num > 50000000) {
    return { isValid: false, error: 'Income seems too high, please check the amount' };
  }
  return { isValid: true, error: null };
};

const validateCreditScore = (score) => {
  // Accept words or numeric scores between 200-900
  if (typeof score === 'string' && isNaN(parseInt(score))) {
    const lowerScore = score.toLowerCase();
    if (['excellent', 'good', 'fair', 'poor'].includes(lowerScore)) {
      return { isValid: true, error: null };
    }
    return { isValid: false, error: 'Credit score must be a number (200-900) or a range like "excellent", "good", "fair", or "poor"' };
  }
  const num = parseInt(score);
  if (isNaN(num)) {
    return { isValid: false, error: 'Credit score must be a valid number' };
  }
  if (num < 200 || num > 900) {
    return { isValid: false, error: 'Credit score must be between 200 and 900' };
  }
  return { isValid: true, error: null };
};

const validateDownPayment = (amount) => {
  const num = parseFloat(amount);
  if (isNaN(num)) {
    return { isValid: false, error: 'Down payment must be a valid number' };
  }
  if (num < 0) {
    return { isValid: false, error: 'Down payment cannot be negative' };
  }
  if (num > 10000000) {
    return { isValid: false, error: 'Down payment seems too high, please check the amount' };
  }
  return { isValid: true, error: null };
};

const validateMonthlyPayment = (amount) => {
  const num = parseFloat(amount);
  if (isNaN(num)) {
    return { isValid: false, error: 'Monthly payment must be a valid number' };
  }
  if (num < 0) {
    return { isValid: false, error: 'Monthly payment cannot be negative' };
  }
  if (num > 100000) {
    return { isValid: false, error: 'Monthly payment seems too high, please check the amount' };
  }
  return { isValid: true, error: null };
};

const validateLoanTerm = (years) => {
  const num = parseInt(years);
  if (isNaN(num)) {
    return { isValid: false, error: 'Loan term must be a valid number of years' };
  }
  if (num < 1) {
    return { isValid: false, error: 'Loan term must be at least 1 year' };
  }
  if (num > 60) {
    return { isValid: false, error: 'Loan term cannot exceed 60 years' };
  }
  return { isValid: true, error: null };
};

const validatePercentage = (rate) => {
  const num = parseFloat(rate);
  if (isNaN(num)) {
    return { isValid: false, error: 'Rate must be a valid number' };
  }
  if (num < 0) {
    return { isValid: false, error: 'Rate cannot be negative' };
  }
  if (num > 50) {
    return { isValid: false, error: 'Rate seems too high, please check the amount' };
  }
  return { isValid: true, error: null };
};

function amount(validate, error, none = /\b(none|nothing|zero|no payments?)\b/i) {
  return input => {
    const match = input.match(/£?\$?(\d+(?:,\d{3})*(?:\.\d+)?)(?:\s*(k|thousand))?/i);
    if (!match) return none?.test(input) ? { value: 0 } : { error };
    const value = Number(match[1].replace(/,/g, '')) * (match[2] ? 1000 : 1);
    const result = validate(value);
    return result.isValid ? { value } : { error: result.error };
  };
}

const registry = [
  {
    field: 'location',
    question: 'Location (town/city and county)',
    guidance: `Please provide your UK location (town/city and county). For example: "London, Greater London" or "Manchester, Greater Manchester".`,
    parse(userMessage) {
      let validationResult;
      // Look for location patterns
      const locationMatch = userMessage.match(/(?:live in|from|located in|i live in|i'm in|i am in)\s+([^,\.]+)/i);
      if (locationMatch) {
        validationResult = validateLocation(locationMatch[1].trim());
        if (validationResult.isValid) {
          return { value: locationMatch[1].trim() };
        } else {
          return { error: validationResult.error };
        }
      } else if (!/\d/.test(userMessage) && !userMessage.toLowerCase().includes('what') && !userMessage.toLowerCase().includes('monthly') && !userMessage.toLowerCase().includes('expenses')) {
        // Only accept if it doesn't contain question words or financial terms
        validationResult = validateLocation(userMessage);
        if (validationResult.isValid) {
          return { value: userMessage.trim() };
        } else {
          return { error: validationResult.error };
        }
      } else {
        return { error: 'Please provide a UK location (town/city and county). For example: "London, Greater London" or "Manchester, Greater Manchester"' };
      }
    },
  },
  {
    field: 'household_income',
    question: 'Household annual gross income (before tax)',
    guidance: `Please enter your household's total annual gross income before tax as a number. Examples: "50000" or "£50,000".`,
    parse: amount(validateIncome, 'Please provide your household annual gross income as a number', null),
  },
  {
    field: 'other_income',
    question: 'Other sources of regular income (if any)',
    guidance: `If you have no other income write "none" or "0". Otherwise give an amount like "2000" or "£2,000" (per year).`,
    parse: amount(validateIncome, 'Please provide other income amount or say "none" if you have no other income', /\b(no|none|zero|don't have|nothing)\b/i),
  },
  {
    field: 'credit_score_range',
    question: 'Estimated credit score or credit range',
    guidance: `You can either give a numeric credit score (e.g. "720") or a range like "excellent", "good", "fair", or "poor".`,
    parse(userMessage) {
      const message = userMessage.toLowerCase().trim();
      let validationResult;
      // Only extract credit score for credit_score_range field
      const match = userMessage.match(/\b(\d{3})\b/);
      if (match) {
        validationResult = validateCreditScore(match[1]);
        if (validationResult.isValid) {
          return { value: match[1] };
        } else {
          return { error: validationResult.error };
        }
      } else if (/excellent/.test(message)) {
        return { value: 'Excellent (740+)' };
      } else if (/good/.test(message)) {
        return { value: 'Good (670-739)' };
      } else if (/fair/.test(message)) {
        return { value: 'Fair (580-669)' };
      } else if (/poor/.test(message)) {
        return { value: 'Poor (below 580)' };
      } else {
        return { error: 'Please provide your credit score as a number (200-900) or a range like "excellent", "good", "fair", or "poor"' };
      }
    },
  },
  {
    field: 'down_payment',
    question: 'Total amount available for a deposit',
    guidance: `Tell me the total amount available for a deposit. Example: "8000" or "£8,000". If none, reply "0".`,
    parse: amount(validateDownPayment, 'Please provide the total amount available for a deposit as a number, or say "none" if you have no deposit'),
  },
  {
    field: 'monthly_debt_payments',
    question: 'Total monthly debt repayments',
    guidance: `Please tell me the total you pay each month towards loans and credit (e.g. "600" or "£600"). If none, reply "0".`,
    parse: amount(validateMonthlyPayment, 'Please provide your total monthly debt payments as a number, or say "none" if you have no debt payments'),
  },
  {
    field: 'max_housing_payment',
    question: 'Desired maximum monthly housing payment',
    guidance: `What's the maximum you'd like to pay each month for housing? Example: "1500" or "£1,500".`,
    parse: amount(validateMonthlyPayment, 'Please provide your desired maximum monthly housing payment as a number'),
  },
  {
    field: 'loan_term_years',
    question: 'Preferred mortgage term (years)',
    guidance: `Enter the mortgage term in years. Examples: "25" or "30".`,
    parse(userMessage) {
      const message = userMessage.toLowerCase().trim();
      let validationResult;
      // Only extract loan term for loan_term_years field
      const match = userMessage.match(/(\d{1,2})(?:\s*(year|yr|years))?/i);
      if (match) {
        validationResult = validateLoanTerm(parseInt(match[1], 10));
        if (validationResult.isValid) {
          return { value: parseInt(match[1], 10) };
        } else {
          return { error: validationResult.error };
        }
      } else if (/30/.test(message)) {
        return { value: 30 };
      } else if (/25/.test(message)) {
        return { value: 25 };
      } else {
        return { error: 'Please provide the mortgage term in years (e.g., 25, 30)' };
      }
    },
  },
  {
    field: 'property_tax_rate',
    question: 'Estimated council tax band or monthly cost',
    guidance: `You can give a council tax monthly amount (e.g. "£120") or a percent if you prefer. Example: "£120" or "1.2%".`,
    parse(userMessage) {
      let validationResult;
      // Only extract council tax for property_tax_rate field
      const percentMatch = userMessage.match(/(\d+(?:\.\d+)?)\s*%/);
      const moneyMatch = userMessage.match(/\£?\$?(\d+(?:,\d{3})*(?:\.\d+)?)/);
      if (percentMatch) {
        validationResult = validatePercentage(parseFloat(percentMatch[1]));
        if (validationResult.isValid) {
          return { value: parseFloat(percentMatch[1]) };
        } else {
          return { error: validationResult.error };
        }
      } else if (moneyMatch) {
        const val = parseFloat(moneyMatch[1].replace(/,/g, ''));
        validationResult = validateMonthlyPayment(val);
        if (validationResult.isValid) {
          return { value: val }; // store monthly council tax in £
        } else {
          return { error: validationResult.error };
        }
      } else {
        return { error: 'Please provide council tax as a monthly amount (e.g., £120) or percentage (e.g., 1.2%)' };
      }
    },
  },
  {
    field: 'insurance_cost',
    question: 'Estimated buildings and contents insurance cost',
    guidance: `Give an estimated monthly or annual buildings & contents insurance amount, e.g. "10" (per month) or "120" (per year). If unsure, reply "unknown".`,
    parse: amount(validateMonthlyPayment, 'Please provide insurance cost as a number, or say "none" if you have no insurance costs'),
  },
  {
    field: 'hoa_fees',
    question: 'Service charges or ground rent (if applicable)',
    guidance: `Enter any service charges or ground rent per month (e.g. "50" or "£50"). If none, reply "0".`,
    parse: amount(validateMonthlyPayment, 'Please provide service charges or ground rent as a number, or say "none" if not applicable'),
  },
  {
    field: 'expected_income_changes',
    question: 'Any major expected changes in income or expenses',
    guidance: `If you don't expect any changes reply "none". Otherwise briefly describe the change (e.g. "starting new job in 6 months" or "expected bonus of £2000 next year").`,
    parse(userMessage) {
      const message = userMessage.toLowerCase().trim();
      // Only extract income changes for expected_income_changes field
      if (/\b(no|none|nothing|not expecting|no major changes)\b/.test(message)) {
        return { value: 'None' };
      } else if (userMessage.trim().length > 0) {
        return { value: userMessage.trim() };
      } else {
        return { error: 'Please describe any expected changes in income or expenses, or say "none" if you don\'t expect any changes' };
      }
    },
  },
];

const byField = new Map(registry.map(entry => [entry.field, entry]));
const questionOrder = registry.map(({ field, question }, index) => ({ field, question, index: index + 1 }));
const answered = value => value !== null && value !== undefined && value !== '';

function progress(record) {
  const completedQuestions = [];
  const remainingQuestions = [];
  for (const question of questionOrder) {
    const answer = record[question.field];
    if (answered(answer)) completedQuestions.push({ ...question, answer });
    else remainingQuestions.push(question);
  }
  const answeredCount = completedQuestions.length;
  const totalQuestions = questionOrder.length;
  const completionPercentage = Math.round(answeredCount / totalQuestions * 100);
  return { completedQuestions, remainingQuestions, answeredCount, totalQuestions, completionPercentage };
}

module.exports = { byField, questionOrder, progress, answered };
