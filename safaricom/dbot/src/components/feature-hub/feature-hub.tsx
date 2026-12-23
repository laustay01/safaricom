import React, { useEffect, useState } from 'react';
import './feature-hub.scss';

type TFeatureHubProps = {
    is_open: boolean;
    onToggle: () => void;
};

const COLOR_CLASSES = ['feature-hub--blue', 'feature-hub--purple', 'feature-hub--green', 'feature-hub--orange'];

const FeatureHub: React.FC<TFeatureHubProps> = ({ is_open, onToggle }) => {
    const [colorIndex, setColorIndex] = useState(0);

    useEffect(() => {
        const interval = setInterval(() => {
            setColorIndex(prev => (prev + 1) % COLOR_CLASSES.length);
        }, 10000); // Change color every 10 seconds

        return () => clearInterval(interval);
    }, []);

    return (
        <button
            type='button'
            className={`feature-hub ${COLOR_CLASSES[colorIndex]} ${is_open ? 'feature-hub--open' : ''}`}
            onClick={onToggle}
            aria-label='Feature Hub'
            title='Feature Hub'
        >
            <span className='feature-hub__icon'>{is_open ? '×' : '+'}</span>
            <span className='feature-hub__label'>Feature Hub</span>
        </button>
    );
};

export default FeatureHub;

